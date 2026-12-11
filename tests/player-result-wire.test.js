import test from 'node:test';
import requirements from '../docs/requirements.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { playerFailure } from '../src/contracts/player-results.js';
import { windowCloseResult } from '../src/inventory/windowClosing.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { httpFixture } from './helpers/httpApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
/** @param {import('node:test').TestContext} t @param {import('../src/contracts/player-application.js').PlayerApplicationPort} application @param {import('../src/contracts/kernel.js').ClockPort} clock */
async function wire(t, application, clock) {
  const input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(bytes, _encoding, done) { messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application, clock, input, output });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  /** @param {any} value */ const send = value => input.write(Buffer.from(JSON.stringify(value) + '\n'));
  let sequence = 0;
  /** @param {string} method @param {any} [params] */
  async function rpc(method, params) {
    const id = 'wire-' + sequence++; send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    for (let i = 0; i < 30; i++) { await flush(); const row = messages.find(value => value.id === id); if (row) return row; }
    throw Error('MCP response absent');
  }
  const initialization = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'result-contract', version: '1' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  /** @type {any[]} */ const tools = [];
  /** @type {string|undefined} */ let cursor;
  for (let index = 0; index < 24; index++) {
    const response = await rpc('tools/list', cursor === undefined ? {} : { cursor }); assert.equal(response.error, undefined);
    tools.push(...response.result.tools); cursor = response.result.nextCursor; if (cursor === undefined) break;
  }
  assert.equal(cursor, undefined); assert.equal(tools.length, 24); assert.equal(new Set(tools.map(tool => tool.name)).size, 24);
  const ajv = new Ajv2020({ strict: true });
  const validators = new Map(tools.map(tool => [tool.name, ajv.compile(tool.outputSchema)]));
  /** @param {string} name @param {string} intent @param {any} [args] @param {boolean} [isError] */
  async function call(name, intent, args = {}, isError = false) {
    const response = await rpc('tools/call', { name, arguments: { intent, ...args } });
    assert.equal(response.error, undefined); assert.equal(response.result.isError, isError, name + '.' + intent + ': ' + JSON.stringify(response.result.structuredContent));
    const value = response.result.structuredContent;
    assert.deepEqual(JSON.parse(response.result.content[0].text), value);
    const validate = validators.get(name); assert.ok(validate); assert.equal(validate(value), true, JSON.stringify(validate.errors));
    return value;
  }
  return { rpc, call, tools, send, messages, initialization };
}

test('实际MCP覆盖20个处理器：观察与动作使用合成就绪前提，规则读取固定官方原型，结果符合独立客户端Schema', async t => {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock, unknownEffects: true }); t.after(game.close);
  const client = await wire(t, game.application, clock), covered = new Set();
  /** @param {string} name @param {string} intent @param {any} [args] */
  async function call(name, intent, args = {}) { const result = await client.call(name, intent, args); covered.add(name + '.' + intent); return result; }
  for (const intent of ['capabilities', 'roles', 'connection', 'player', 'world', 'survival', 'death']) {
    const value = await call('get_game_context', intent); assert.equal(value.kind, 'result'); assert.equal(value.outcome, 'achieved'); assert.equal(Object.hasOwn(value, 'operation'), false);
  }
  for (const intent of ['inventory', 'equipment', 'item']) await call('inspect_inventory', intent, intent === 'item' ? { slot: 0 } : {});
  await call('control_session', 'connect');
  const first = await call('wait_for', 'duration', { durationMs: 50 });
  const queued = await call('wait_for', 'duration', { durationMs: 50 });
  await call('wait_for', 'duration', { durationMs: 50 });
  await call('inspect_operations', 'list');
  const status = await call('inspect_operations', 'status', { operationRef: first.operation.ref }); assert.equal(status.data.operation.state, 'running');
  const cancelled = await call('control_operations', 'cancel', { operationRef: queued.operation.ref });
  assert.equal(cancelled.data.changed, true); assert.equal(cancelled.data.targetOperation.state, 'cancelled');
  const clear = await call('control_operations', 'clear_pending'); assert.equal(clear.data.requestedCount, 1);
  const interrupted = await call('control_operations', 'interrupt', { operationRef: first.operation.ref });
  assert.equal(interrupted.kind, 'accepted'); assert.equal(interrupted.data.targetOperation.state, 'interrupting');
  await flush();
  const terminal = await call('inspect_operations', 'status', { operationRef: first.operation.ref });
  assert.equal(terminal.outcome, 'achieved'); assert.equal(terminal.data.operation.state, 'interrupted');
  assert.equal(terminal.data.operation.outcome, 'unknown'); assert.equal(terminal.data.operation.error.retry, 'inspect_first');
  assert.equal(Object.hasOwn(terminal, 'error'), false);
  await call('control_session', 'disconnect');
  const itemRules = await call('query_rules', 'item', { item: 'minecraft:stone' });
  assert.equal(itemRules.data.item.names.zh_cn, '石头');
  const itemsRules = await call('query_rules', 'items', { query: '钻石剑' });
  assert.equal(itemsRules.data.match, 'exact'); assert.equal(itemsRules.data.items[0].id, 'minecraft:diamond_sword');
  assert.equal(covered.size, 20);
  const unsupported = await client.call('query_rules', 'recipes', {}, true);
  assert.equal(unsupported.kind, 'rejected'); assert.equal(unsupported.error.code, 'UNSUPPORTED_CAPABILITY');
  assert.equal(game.bots[0].queue.inspect().retained, 3);
  assert.equal(JSON.stringify(terminal).includes('effectRef'), false);
});

test('实际HTTP与MCP使用同一玩家结果和拒绝形状，连接权限错误不冒充接受或未知效果', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const client = await wire(t, f.game.application, f.clock);
  const http = await f.request('/api/player/call', { headers: login.headers, body: {
    requestId: 'survival', name: 'get_game_context', arguments: { intent: 'survival' }
  } });
  assert.equal(http.status, 200);
  assert.deepEqual(http.body.result, await client.call('get_game_context', 'survival'));
  const args = { intent: 'survival', roleRef: 'not-owned' };
  const refused = await f.request('/api/player/call', { headers: login.headers, body: { requestId: 'foreign', name: 'get_game_context', arguments: args } });
  assert.equal(refused.status, 422); assert.equal(refused.body.ok, false); assert.equal(Object.hasOwn(refused.body, 'error'), false);
  const mcp = await client.call('get_game_context', 'survival', { roleRef: 'not-owned' }, true);
  assert.deepEqual(refused.body.result, mcp); assert.equal(mcp.kind, 'rejected'); assert.equal(mcp.error.code, 'ROLE_REQUIRED');
  assert.equal(f.game.bots[0].queue.inspect().retained, 0);
});

test('关窗写入未确认时MCP标错且HTTP保留200和关窗数据，已确认关窗仍成功', async t => {
  const f = await httpFixture(); t.after(f.close);
  let close = windowCloseResult('unknown', null, true, 2, '关闭包结果未确认。');
  Object.assign(f.game.bots[0], { windowControl: { close: async () => close } });
  const login = await f.login(), client = await wire(t, f.game.application, f.clock);
  async function http(/** @type {string} */ requestId) {
    const reply = await f.request('/api/player/call', { headers: login.headers, body: { requestId, name: 'access_object', arguments: { intent: 'close' } } });
    assert.equal(reply.status, 200); assert.equal(reply.body.ok, true); return reply.body.result;
  }
  const input = await http('uncertain-close'), unknown = await client.call('access_object', 'close', {}, true);
  assert.deepEqual(input, unknown);
  assert.deepEqual(unknown, { kind: 'result', outcome: 'unknown', data: close.data,
    error: { code: 'EFFECT_UNCONFIRMED', message: close.data.message, retry: 'inspect_first' } });
  const validate = new Ajv2020({ strict: true }).compile(client.tools.find(tool => tool.name === 'access_object').outputSchema);
  const { error, ...bare } = unknown;
  assert.equal(validate(bare), false);
  assert.equal(validate({ ...unknown, error: { ...error, retry: 'safe' } }), false);
  assert.equal(validate({ ...unknown, error: { ...error, code: 'ACTION_FAILED' } }), false);
  close = windowCloseResult('achieved', true, true, 2, null);
  const confirmed = await client.call('access_object', 'close');
  assert.deepEqual(confirmed, { kind: 'result', outcome: 'achieved', data: close.data });
  assert.deepEqual(await http('confirmed-close'), confirmed);
});

/** 实际tools/list的公开Schema由独立客户端编译；部分终态邻例取自真实status结果，非实际游戏证据。 */
/** @param {import('node:test').TestContext} t @param {boolean} [unknownEffects] */
async function schemaFixture(t, unknownEffects = false) {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock, unknownEffects }); t.after(game.close);
  const client = await wire(t, game.application, clock);
  /** @param {string} name */ function validator(name) {
    const tool = client.tools.find(tool => tool.name === name); assert.ok(tool);
    return new Ajv2020({ strict: true }).compile(tool.outputSchema);
  }
  return { ...client, clock, game, validator };
}
for (const scenario of ['active-achieved', 'completed-without-data', 'cancelled-achieved']) test('实际发布wait_for Schema的终态反例：' + scenario, async t => {
  const f = await schemaFixture(t), validate = f.validator('wait_for');
  const accepted = await f.call('wait_for', 'duration', { durationMs: 50 }); assert.equal(validate(accepted), true);
  /** @type {any} */ let value;
  if (scenario === 'active-achieved') value = { kind: 'result', operation: accepted.operation, outcome: 'achieved', data: { waitedMs: 50 } };
  else if (scenario === 'completed-without-data') {
    await flush(); f.clock.advanceTo(50); await flush();
    const status = (await f.call('inspect_operations', 'status', { operationRef: accepted.operation.ref })).data.operation;
    assert.equal(status.state, 'completed');
    value = { kind: 'result', operation: { ref: status.ref, state: status.state }, outcome: status.outcome, data: status.data };
    assert.equal(validate(value), true); delete value.data;
  } else {
    const queued = await f.call('wait_for', 'duration', { durationMs: 50 });
    const status = (await f.call('control_operations', 'cancel', { operationRef: queued.operation.ref })).data.targetOperation;
    assert.equal(status.state, 'cancelled');
    value = { kind: 'result', operation: { ref: status.ref, state: status.state }, outcome: status.outcome };
    assert.equal(validate(value), true); value.outcome = 'achieved';
  }
  assert.equal(validate(value), false);
});

test('实际MCP超时产生unknown，发布Schema拒绝safe重试指示', async t => {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock }); t.after(game.close);
  /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort} */
  const application = { ...game.application, call: async (name, args, context) => {
    await game.application.call(name, args, context);
    return new Promise(() => {});
  } };
  const client = await wire(t, application, clock);
  const pending = client.rpc('tools/call', { name: 'get_game_context', arguments: { intent: 'survival' } });
  await flush(); clock.advanceTo(120000); const response = await pending;
  assert.equal(response.result.isError, true);
  const value = response.result.structuredContent, tool = client.tools.find(tool => tool.name === 'get_game_context');
  assert.equal(value.outcome, 'unknown'); assert.equal(value.error.retry, 'inspect_first');
  const validate = new Ajv2020({ strict: true }).compile(tool.outputSchema); assert.equal(validate(value), true);
  const invalid = JSON.parse(JSON.stringify(value)); invalid.error.retry = 'safe'; assert.equal(validate(invalid), false);
});

test('实际MCP查询unknown目标，发布Schema拒绝将目标错误改成safe', async t => {
  const f = await schemaFixture(t, true), accepted = await f.call('wait_for', 'duration', { durationMs: 50 });
  await flush(); f.clock.advanceTo(50); await flush();
  const value = await f.call('inspect_operations', 'status', { operationRef: accepted.operation.ref });
  assert.equal(value.outcome, 'achieved'); assert.equal(value.data.operation.outcome, 'unknown');
  const validate = f.validator('inspect_operations'); assert.equal(validate(value), true);
  const invalid = JSON.parse(JSON.stringify(value)); invalid.data.operation.error.retry = 'safe'; assert.equal(validate(invalid), false);
});

for (const scenario of ['confirmed-without-position', 'missing-position-reason']) test('实际发布player Schema的位置资格反例：' + scenario, async t => {
  const f = await schemaFixture(t), value = await f.call('get_game_context', 'player');
  assert.equal(value.data.player.position, null); assert.equal(value.data.player.positionReason, 'not_synced');
  const validate = f.validator('get_game_context'); assert.equal(validate(value), true);
  const invalid = JSON.parse(JSON.stringify(value));
  if (scenario === 'confirmed-without-position') invalid.data.player.positionConfirmed = true;
  else delete invalid.data.player.positionReason;
  assert.equal(validate(invalid), false);
});
test('实际MCP校正未回复的已知坐标是位置资格合法邻例', async t => {
  const f = await schemaFixture(t);
  const reply = f.game.bots[0].player.applyPosition({ sequence: 4, teleportId: 1, flags: 0, x: 12, y: 70, z: -3, yaw: 45, pitch: -15 });
  const value = await f.call('get_game_context', 'player');
  assert.deepEqual(value.data.player.position, { x: 12, y: 70, z: -3, yaw: 45, pitch: -15 }); assert.equal(value.data.player.positionConfirmed, false);
  assert.equal(Object.hasOwn(value.data.player, 'positionReason'), false); assert.equal(f.validator('get_game_context')(value), true);
  reply.complete();
});

test('实际 MCP 受理单次挖放，公开终态区分方块变化与扣料，客户端可复核输入及输出 Schema', async t => {
  const clock = new FakeClock(), game = playerApplicationFixture({clock});
  const position = {x:-1,y:64,z:3};
  /** @type {string[]} */ const calls = [];
  /** @type {import('../src/contracts/player-application.js').BlockActionsPort} */
  const actions = {
    async interact() { throw new Error('意外的交互入口'); },
    async dig(input) {
      assert.deepEqual(input,{...position,expectedState:'dirt',face:'east'});
      calls.push('dig');
      return createActionResult('achieved',{position,beforeBlock:'minecraft:dirt',afterBlock:'minecraft:air',
        face:'east',hitPoint:{x:0,y:64.5,z:3.5},hand:'main',sentToServer:true,dug:true,reason:null});
    },
    async place(input) {
      calls.push('place');
      const confirmed = input.expectedState === 'air';
      return createActionResult(confirmed ? 'achieved' : 'unknown',{
        position,beforeBlock:'minecraft:air',afterBlock:confirmed ? 'minecraft:dirt' : null,face:'up',hitPoint:{x:-.5,y:64,z:3.5},hand:'main',
        item:input.item,placed:confirmed,consumedCount:confirmed ? 1 : null,sentToServer:true,reason:confirmed ? null : 'confirmationUnavailable'
      });
    }
  };
  const app = createPlayerApplication({bots:game.bots.map((bot,i)=>i === 0 ? {...bot,blockActions:actions} : bot),
    allowedBotNames:['A'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await game.close();});
  const client = await wire(t,app,clock);
  const spec = client.tools.find(tool=>tool.name==='operate_block');
  const inputSchema = new Ajv2020({strict:true}).compile(spec.inputSchema);
  const args = {intent:'place',...position,item:'dirt',expectedState:'air',desiredState:'minecraft:dirt',face:'up'};
  assert.ok(inputSchema(args));
  assert.ok(inputSchema({intent:'dig',...position,expectedState:'stone_slab[type=bottom,waterlogged=false]'}));
  for (const input of [{...args,x:0.5},{...args,item:undefined},{...args,desiredState:'dirt[badname]'},
    {...args,expectedState:'stone_slab[type=bottom,type=top]'},{...args,face:'invalid'},{...args,extra:1},
    {intent:'dig',...position,desiredState:'air'}]) assert.equal(inputSchema(input),false);
  /** @param {'dig'|'place'} intent @param {Record<string,unknown>} input */
  async function run(intent,input) {
    const accepted = await client.call('operate_block',intent,input);
    assert.ok(accepted.operation?.ref);
    let operation;
    for(let i=0;i<20;i++){
      const status=await client.call('inspect_operations','status',{operationRef:accepted.operation.ref});
      operation=status.data.operation;
      if(['completed','failed'].includes(operation.state))return operation;
      await flush();
    }
    assert.fail('动作没有进入终态：'+intent);
  }
  const dug=await run('dig',{...position,expectedState:'dirt',face:'east'});
  assert.equal(dug.outcome,'achieved');assert.equal(dug.data.dug,true);
  assert.deepEqual([dug.data.beforeBlock,dug.data.afterBlock],['minecraft:dirt','minecraft:air']);
  const placed=await run('place',args);
  assert.equal(placed.outcome,'achieved');assert.equal(placed.data.placed,true);assert.equal(placed.data.consumedCount,1);
  const outputSchema = new Ajv2020({strict:true}).compile(spec.outputSchema);
  const result = {kind:'result',operation:{ref:'test-operation',state:'completed'},outcome:'achieved'};
  assert.equal(outputSchema({...result,data:placed.data}),true);
  assert.equal(outputSchema({...result,data:{...placed.data,consumedCount:null}}),false);
  assert.equal(outputSchema({...result,data:{...placed.data,hitPoint:null}}),false);
  assert.equal(outputSchema({...result,data:{...placed.data,dug:false}}),false);
  assert.equal(outputSchema({...result,data:{...dug.data,consumedCount:1}}),false);
  assert.equal(outputSchema({...result,data:{...dug.data,extra:true}}),false);
  assert.equal(outputSchema({...result,data:{...dug.data,sentToServer:false}}),false);
  const uncertain=await run('place',{...position,item:'dirt'});
  assert.equal(uncertain.outcome,'unknown');assert.equal(uncertain.error.retry,'inspect_first');
  assert.equal(uncertain.data.afterBlock,null);assert.equal(uncertain.data.consumedCount,null);
  assert.deepEqual(calls,['dig','place','place']);
});

test('实际MCP目录的不可用描述与真实公开错误码一致', async t => {
  const f = await schemaFixture(t);
  const value = await f.call('query_rules', 'recipes', {}, true);
  const unsupported = f.tools.flatMap(tool => tool.inputSchema.oneOf).filter(branch => branch.description.includes('尚未实现'));
  assert.equal(unsupported.length, 122 - requirements.initialSourceRelease.implementedIntents.length - requirements.unreleasedImplementedIntents.length); assert.equal(value.error.code, 'UNSUPPORTED_CAPABILITY');
  assert.ok(unsupported.every(branch => branch.description.includes(value.error.code)));
});


test('普通客户端从实际MCP超时未知响应取回已受理操作引用并查询，不重新执行',async t=>{
 const clock=new FakeClock(),game=playerApplicationFixture({clock,unknownEffects:true});t.after(game.close);
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort} */
 const application={...game.application,call:async(name,args,context)=>{
  const result=await game.application.call(name,args,context);
  if(name==='wait_for')return new Promise(()=>{});
  return result;
 }};
 const client=await wire(t,application,clock);
 const pending=client.rpc('tools/call',{name:'wait_for',arguments:{intent:'duration',durationMs:50}});
 await flush();clock.advanceTo(120000);const response=await pending,value=response.result.structuredContent;
 assert.equal(response.result.isError,true);assert.equal(value.outcome,'unknown');assert.equal(value.error.retry,'inspect_first');
 assert.ok(value.operation);assert.equal(typeof value.operation.ref,'string');
 assert.ok(['queued','running'].includes(value.operation.state));
 const validate=new Ajv2020({strict:true}).compile(client.tools.find(tool=>tool.name==='wait_for').outputSchema);
 assert.equal(validate(value),true,JSON.stringify(validate.errors));assert.equal(game.bots[0].queue.inspect().retained,1);
 await flush();
 const status=await client.call('inspect_operations','status',{operationRef:value.operation.ref});
 assert.equal(status.outcome,'achieved');assert.equal(status.data.operation.ref,value.operation.ref);
 assert.equal(status.data.operation.outcome,'unknown');assert.equal(game.bots[0].queue.inspect().retained,1);
 // 从真实终态查询构造契约支持的wait终态邻例；不声称handler本次返回了该终态外壳。
 const terminal={kind:'result',operation:{ref:status.data.operation.ref,state:status.data.operation.state},outcome:'unknown',error:status.data.operation.error};
 assert.equal(validate(terminal),true,JSON.stringify(validate.errors));
});


test('MCP接受记录资源声明实际模板，隔离实例并严格校验URI',async t=>{
 const clock=new FakeClock(),game=playerApplicationFixture({clock});t.after(game.close);
 const client=await wire(t,game.application,clock),other=await wire(t,game.application,clock);
 assert.deepEqual(client.initialization.result.capabilities.resources,{});
 const templates=await client.rpc('resources/templates/list',{});
 assert.equal(templates.result.resourceTemplates.length,1);
 assert.equal(templates.result.resourceTemplates[0].uriTemplate,'craftbody://request/{requestId}');
 assert.deepEqual((await client.rpc('resources/list',{})).result.resources,[]);
 client.send({jsonrpc:'2.0',id:'only-first-instance',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});await flush();
 const accepted=client.messages.find(row=>row.id==='only-first-instance');assert.ok(accepted);
 const uri='craftbody://request/'+encodeURIComponent(JSON.stringify(accepted.id));
 const result=await client.rpc('resources/read',{uri});
 const value=JSON.parse(result.result.contents[0].text);
 assert.equal(result.result.contents[0].uri,uri);assert.equal(result.result.contents[0].mimeType,'application/json');
 assert.equal(value.requestId,accepted.id);assert.equal(value.delivery,'completed');
 assert.deepEqual(value.acceptance,{status:'recorded',operation:accepted.result.structuredContent.operation});
 assert.equal((await other.rpc('resources/read',{uri})).error.code,-32002);
 for(const id of [0,'0','方块/😀']){
  client.send({jsonrpc:'2.0',id,method:'ping'});await flush();
  const target='craftbody://request/'+encodeURIComponent(JSON.stringify(id)),read=await client.rpc('resources/read',{uri:target});
  assert.equal(read.error,undefined);const record=JSON.parse(read.result.contents[0].text);
  assert.equal(record.requestId,id);assert.equal(record.delivery,'completed');assert.deepEqual(record.acceptance,{status:'not_recorded'});
 }

 for(const input of ['file:///etc/passwd','craftbody://request/%','craftbody://request/%22missing%22','craftbody://request/false','craftbody://request/[]']){
  const response=await client.rpc('resources/read',{uri:input});assert.ok([-32602,-32002].includes(response.error.code));
 }
 assert.equal((await client.rpc('resources/read',{uri:uri+'?extra=1'})).error.code,-32602);
 assert.equal((await client.rpc('resources/read',{uri,extra:true})).error.code,-32602);
 assert.equal(game.bots[0].queue.inspect().retained,1);
 clock.advanceTo(50);await flush();
 // 模拟内部维护确认并释放已知终态；客户端恢复引用仍只来自实际资源响应。
 assert.equal(game.bots[0].queue.acknowledge(game.bots[0].queue.list()[0].requestRef),true);
 await client.call('get_game_context','roles');
 assert.equal(game.application.getAcceptedOperation('not-a-request'),null);
 const retained=await client.rpc('resources/read',{uri});
 assert.deepEqual(JSON.parse(retained.result.contents[0].text).acceptance,value.acceptance);
 const expired=await client.call('inspect_operations','status',{operationRef:value.acceptance.operation.ref},true);
 assert.equal(expired.error.code,'OPERATION_EXPIRED');
});
test('MCP取消不发迟到响应，普通客户端按原ID只读恢复接受句柄',async t=>{
 const clock=new FakeClock(),game=playerApplicationFixture({clock,unknownEffects:true});t.after(game.close);
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort} */
 const application={...game.application,call:async(name,args,context)=>{const result=await game.application.call(name,args,context);return name==='wait_for'?new Promise(()=>{}):result;}};
 const client=await wire(t,application,clock),id='cancelled/known';
 const request={jsonrpc:'2.0',id,method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}};
 client.send(request);await flush();assert.equal(game.bots[0].queue.inspect().retained,1);
 client.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id,reason:'client cancelled'}});await flush();
 assert.equal(client.messages.some(row=>row.id===id),false);
 const read=await client.rpc('resources/read',{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify(id))});
 assert.equal(read.error,undefined);const record=JSON.parse(read.result.contents[0].text);
 assert.equal(record.delivery,'cancelled');assert.equal(record.acceptance.status,'recorded');assert.ok(record.acceptance.operation.ref);
 client.send(request);await flush();assert.equal(game.bots[0].queue.inspect().retained,1);
 const status=await client.call('inspect_operations','status',{operationRef:record.acceptance.operation.ref});
 assert.equal(status.data.operation.ref,record.acceptance.operation.ref);
});
