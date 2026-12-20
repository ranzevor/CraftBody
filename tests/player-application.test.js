import test from 'node:test';
import { readFile } from 'node:fs/promises';
import requirements from '../docs/requirements.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { playerApplicationFixture,unavailableCapability } from './helpers/playerApplication.js';
import { PlayerToolError } from '../src/application/playerTools.js';
import { FakeClock } from './helpers/fakeClock.js';
const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
/** @param {string} code */
const error = code => /** @param {unknown} value */ value => value instanceof PlayerToolError && value.code === code;

test('玩家 API 的已接入工具表与版本矩阵逐项对应',async()=>{
  const api=await readFile(new URL('../docs/player-api.md',import.meta.url),'utf8');
  const section=api.split('| 已接入工具 | 意图 |')[1]?.split(/\r?\n\r?\n/u)[0];
  assert.ok(section);
  const documented=section.split(/\r?\n/u).flatMap(line=>{
    const row=/^\| ([a-z_]+) \| ([a-z_、]+) \|$/u.exec(line);
    return row?row[2].split('、').map(intent=>row[1]+'.'+intent):[];
  });
  assert.deepEqual(documented.sort(),[...requirements.initialSourceRelease.implementedIntents,...requirements.unreleasedImplementedIntents].sort());
});

test('玩家目录24/122，已实现分发与未实现错误分开；参数不能注入权限', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  const tools = f.application.listTools();
  assert.equal(tools.length, 24);
  assert.equal(tools.reduce((sum, tool) => sum + tool.inputSchema.oneOf.length, 0), 122);
  assert.ok(tools.every(tool => tool.inputSchema.oneOf.every(/** @param {any} branch */ branch => branch.additionalProperties === false)));
  const capabilities = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'capabilities' }, { requestKey: 'caps', signal }));
  const entries = /** @type {any[]} */ (capabilities.data.tools).flatMap(tool => tool.intents);
  const implemented = capabilities.data.tools.flatMap((/** @type {any} */ tool) => tool.intents
    .filter((/** @type {any} */ entry) => entry.implementation === 'implemented')
    .map((/** @type {any} */ entry) => tool.name + '.' + entry.intent));
  assert.equal(requirements.initialSourceRelease.implementedIntents.length,37);
  assert.ok(requirements.initialSourceRelease.implementedIntents.includes('access_object.close'));
  assert.ok(requirements.unreleasedImplementedIntents.includes('access_object.open'));
  assert.deepEqual(implemented.sort(), [...requirements.initialSourceRelease.implementedIntents, ...requirements.unreleasedImplementedIntents].sort());
  assert.equal(entries.filter(entry => entry.gameVerification === 'unverified').length, 122);
  const missing=unavailableCapability();
  await assert.rejects(f.application.call(missing.name,{intent:missing.intent},{requestKey:'unsupported',signal}),error('capabilityUnavailable'));
  await assert.rejects(f.application.call('write_content',{intent:'edit'},{requestKey:'incomplete-book',signal}),error('invalidParameters'));
  await assert.rejects(f.application.call('query_rules', {intent:'materials'}, {requestKey:'missing-recipe',signal}),error('invalidParameters'));
  await assert.rejects(f.application.call('query_rules', {intent:'recipes'}, {requestKey:'unsynced',signal}),error('observationUnavailable'));
  for (const args of [{ intent: 'survival', authorizationScope: { permissions: ['all'] } }, { intent: 'survival', roleRef: null }, { intent: 'item', slot: 46 }]) {
    const name = args.intent === 'item' ? 'inspect_inventory' : 'get_game_context';
    await assert.rejects(f.application.call(name, args, { requestKey: 'bad', signal }), error('invalidParameters'));
  }
});

test('真实玩家归约和库存模型只输出游戏字段；角色白名单与默认选择封闭', async t => {
  const f = playerApplicationFixture({ allowed: ['A'], defaultBot: null }); t.after(f.close);
  const roles = /** @type {any[]} */ ((/** @type {any} */ (await f.application.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles', signal }))).data.roles);
  assert.equal(roles.length, 1); assert.equal(roles[0].name, 'A');
  await assert.rejects(f.application.call('get_game_context', { intent: 'survival' }, { requestKey: 'noRole', signal }), error('roleRequired'));
  await assert.rejects(f.application.call('get_game_context', { intent: 'survival', roleRef: 'B' }, { requestKey: 'wrongRole', signal }), error('roleRequired'));
  const survival = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'survival', roleRef: roles[0].roleRef }, { requestKey: 'survival', signal }));
  assert.equal(/** @type {any} */ (survival.data.survival).health, 17);
  const inventory = /** @type {any} */ (await f.application.call('inspect_inventory', { intent: 'inventory', roleRef: roles[0].roleRef }, { requestKey: 'inventory', signal }));
  assert.equal(/** @type {any} */ (inventory.data.inventory).slots.length, 46);
  const json = JSON.stringify({ roles, survival, inventory });
  for (const field of ['private-A', 'sessionRef', 'epoch', 'configurationEpoch', 'source', 'sequence', 'stateId', 'entityRevision', 'authorizationScope']) assert.equal(json.includes(field), false, field);
});

test('分类结果必须吻合窗口、物品和槽位，数量不可重算或遗漏',async t=>{
  const f=playerApplicationFixture(),bot=f.bots[0];t.after(f.close);
  const group={item:'minecraft:bread',count:3,likeSlot:9,stacks:[{slot:9,count:1},{slot:45,count:2}],
    maxStackSize:64,food:true,stackable:true,durable:false,container:false};
  const all={status:'complete',reason:null,windowRef:null,groups:[group],unknownSlots:[],
    emptySlots:Array.from({length:35},(_,i)=>10+i)};
  let result=/** @type {object} */(all);
  Object.assign(bot,{observations:{...bot.observations,classify:()=>result}});
  /** @param {object} [selection] */
  const read=(selection={})=>f.application.call('inspect_inventory',{intent:'classify',...selection},{requestKey:'items',signal});
  assert.deepEqual(await read(),{kind:'result',outcome:'achieved',data:all});
  await assert.rejects(read({item:'apple'}),error('invalidResult'));
  await assert.rejects(read({windowRef:'chest'}),error('invalidResult'));
  for(const row of [
    {count:4},{likeSlot:45},{likeSlot:10},{stacks:[{slot:9,count:1},{slot:9,count:2}]},
    {stacks:[{slot:9,count:1},{slot:10,count:2}]},{stacks:[{slot:9,count:1},{slot:8,count:2}]}
  ]){
    result={...all,groups:[{...group,...row}]};
    await assert.rejects(read({item:'bread'}),error('invalidResult'));
  }
  result={...all,emptySlots:[]};
  await assert.rejects(read(),error('invalidResult'));
  assert.deepEqual(await read({item:'bread'}),{kind:'result',outcome:'achieved',data:result});
  result={...all,windowRef:'chest',emptySlots:Array.from({length:89},(_,i)=>i+46)};
  await assert.rejects(read({windowRef:'chest'}),error('invalidResult'));
  result={...all,status:'partial',reason:'itemStackUnavailable',unknownSlots:[10]};
  await assert.rejects(read(),error('invalidResult'));
});

test('真实动作队列受理、往返查询、同请求复用与跨Bot拒绝', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const roles = /** @type {any[]} */ ((/** @type {any} */ (await f.application.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles', signal }))).data.roles);
  const args = { intent: 'duration', durationMs: 50, timeoutMs: 100 };
  const first = /** @type {any} */ (await f.application.call('wait_for', args, { requestKey: 'wait', signal }));
  const same = /** @type {any} */ (await f.application.call('wait_for', args, { requestKey: 'wait', signal }));
  assert.equal(first.operation.ref, same.operation.ref); assert.equal(f.bots[0].queue.inspect().retained, 1);
  await assert.rejects(f.application.call('wait_for', { ...args, roleRef: roles[1].roleRef }, { requestKey: 'wait', signal }), error('requestConflict'));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref, roleRef: roles[1].roleRef }, { requestKey: 'wrong', signal }), error('operationNotFound'));
  await flush(); clock.advanceTo(50); await flush();
  const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref }, { requestKey: 'get', signal }));
  assert.equal(status.data.operation.state, 'completed'); assert.deepEqual(status.data.operation.data, { waitedMs: 50 });
  const repeated = /** @type {any} */ (await f.application.call('wait_for', args, { requestKey: 'wait', signal }));
  assert.equal(repeated.operation.ref, first.operation.ref); assert.deepEqual(repeated, first);
});



test('终态操作仅在显式确认后释放，运行态确认保持记录', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const first = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50, timeoutMs: 100 }, { requestKey: 'ack-action', signal }));
  await flush();
  const running = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref, acknowledgeTerminal: true }, { requestKey: 'ack-running', signal }));
  assert.equal(running.data.acknowledged, false); assert.equal(running.data.operation.state, 'running'); assert.equal(f.bots[0].queue.inspect().retained, 1);
  clock.advanceTo(50); await flush();
  const terminal = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref, acknowledgeTerminal: true }, { requestKey: 'ack-terminal', signal }));
  assert.equal(terminal.data.acknowledged, true); assert.equal(terminal.data.operation.state, 'completed'); assert.equal(f.bots[0].queue.inspect().retained, 0);
  await assert.rejects(f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref }, { requestKey: 'after-ack', signal }), error('operationExpired'));
  const reused = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 20, timeoutMs: 100 }, { requestKey: 'ack-action', signal }));
  assert.equal(reused.kind, 'accepted'); assert.notEqual(reused.operation.ref, first.operation.ref);
});

test('玩家取消、清除等待和断线收敛；操作接口不暴露或取消管理任务', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const a = f.bots[0], request = (/** @type {string} */ key) => ({ requestKey: key, signal });
  const external = a.queue.enqueue({ requestRef: 'management-private', fingerprint: 'b'.repeat(64), scope: a.actionAuthorization, budgetMs: 900,
    execute: context => clock.waitUntil(300, context.signal) });
  await flush();
  const first = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 40 }, request('one')));
  const second = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 40 }, request('two')));
  const listed = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list' }, request('list')));
  assert.equal(/** @type {any[]} */ (listed.data.operations).length, 2);
  assert.equal((/** @type {any} */ (await f.application.call('control_operations', { intent: 'interrupt' }, request('interrupt')))).data.changed, false);
  assert.equal(external.snapshot().status, 'running');
  assert.equal((/** @type {any} */ (await f.application.call('control_operations', { intent: 'cancel', operationRef: first.operation.ref }, request('cancel')))).data.changed, true);
  assert.equal((/** @type {any} */ (await f.application.call('control_operations', { intent: 'clear_pending' }, request('clear')))).data.requestedCount, 1);
  assert.equal((/** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: second.operation.ref }, request('second')))).data.operation.state, 'cancelled');
  const receipt = /** @type {any} */ (await f.application.call('control_session', { intent: 'disconnect' }, request('disconnect')));
  assert.equal(receipt.kind, 'result'); assert.equal(a.disconnects, 1);
  assert.equal((await external.done).status, 'cancelled');
});

test('取消已受理请求不会重发；非法JSON对象和中止调用不执行', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  let traps = 0;
  const proxy = new Proxy({}, { ownKeys() { traps++; throw new Error('private'); } });
  await assert.rejects(f.application.call('get_game_context', proxy, { requestKey: 'proxy', signal }), error('invalidParameters'));
  assert.equal(traps, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.application.call('control_session', { intent: 'connect' }, { requestKey: 'aborted', signal: controller.signal }), error('cancelled'));
  assert.equal(f.bots[0].connects, 0);
  const accepted = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'cancelled', signal }));
  await flush(); assert.equal(f.application.cancelRequest('cancelled'), true); await flush();
  const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, { requestKey: 'status', signal }));
  assert.equal(status.data.operation.state, 'interrupted'); assert.equal(f.application.cancelRequest('cancelled'), false);
});


test('未就绪时拒绝等待且不入队、不隔离；已受理请求仍可查询原结果', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  const first = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'old', signal }));
  await flush();
  f.bots[0].session.disconnect(); await flush();
  await assert.rejects(f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'new', signal }), error('sessionNotReady'));
  assert.equal(f.bots[0].queue.inspect().retained, 1);
  assert.equal(f.bots[0].queue.inspect().blocked, false);
  assert.equal(f.bots[0].session.inspect().isolated, false);
  const replay = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'old', signal }));
  assert.equal(replay.operation.ref, first.operation.ref); assert.deepEqual(replay, first);
});
