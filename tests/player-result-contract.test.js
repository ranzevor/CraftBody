import test from 'node:test';
import assert from 'node:assert/strict';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { copyAcceptedOperation } from '../src/contracts/player-results.js';
const signal = new AbortController().signal;
const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

test('实际玩家应用的读取结果使用kind/outcome/data，普通查询没有自身操作句柄', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  const roles = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'roles' }, request('roles')));
  assert.equal(roles.kind, 'result'); assert.equal(roles.outcome, 'achieved'); assert.equal(roles.data.roles.length, 2);
  assert.equal(Object.hasOwn(roles, 'operation'), false); assert.equal(Object.hasOwn(roles, 'roles'), false);
  const survival = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'survival' }, request('health')));
  assert.equal(survival.kind, 'result'); assert.equal(survival.data.survival.health, 17);
});

test('真实队列已完成后的同请求重放仍保留原接受回执，当前终态只从data.operation查询', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const args = { intent: 'duration', durationMs: 50 };
  const first = /** @type {any} */ (await f.application.call('wait_for', args, request('wait')));
  assert.equal(first.kind, 'accepted'); assert.ok(first.operation.ref); assert.ok(['queued', 'running'].includes(first.operation.state));
  assert.equal(Object.hasOwn(first, 'outcome'), false); assert.equal(Object.hasOwn(first, 'accepted'), false);
  await flush(); clock.advanceTo(50); await flush();
  const repeated = await f.application.call('wait_for', args, request('wait'));
  assert.deepEqual(repeated, first); assert.equal(f.bots[0].queue.inspect().retained, 1);
  const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref }, request('status')));
  assert.equal(status.kind, 'result'); assert.equal(status.outcome, 'achieved'); assert.equal(Object.hasOwn(status, 'operation'), false);
  assert.equal(status.data.operation.ref, first.operation.ref); assert.equal(status.data.operation.state, 'completed');
  assert.equal(status.data.operation.outcome, 'achieved'); assert.deepEqual(status.data.operation.data, { waitedMs: 50 });
});

test('真实中断回执将受控操作放在data.targetOperation，未知效果不能变成本次查询失败', async t => {
  const f = playerApplicationFixture({ unknownEffects: true }); t.after(f.close);
  const first = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('wait')));
  await flush();
  const control = /** @type {any} */ (await f.application.call('control_operations', { intent: 'interrupt', operationRef: first.operation.ref }, request('stop')));
  assert.equal(control.kind, 'accepted'); assert.equal(Object.hasOwn(control, 'operation'), false); assert.equal(Object.hasOwn(control, 'outcome'), false);
  assert.equal(control.data.targetOperation.ref, first.operation.ref); assert.equal(control.data.targetOperation.state, 'interrupting');
  await flush();
  const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref }, request('status')));
  assert.equal(status.outcome, 'achieved'); assert.equal(status.data.operation.state, 'interrupted');
  assert.equal(status.data.operation.outcome, 'unknown'); assert.equal(status.data.operation.error.retry, 'inspect_first');
  assert.equal(Object.hasOwn(status, 'error'), false); assert.equal(JSON.stringify(status).includes('effectRef'), false);
});

test('实际24工具目录发布版本和封闭outputSchema，未实现分支不伪造成功形状', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  for (const tool of /** @type {any[]} */ (f.application.listTools())) {
    assert.equal(tool._meta['craftbody/toolContractVersion'], 1); assert.equal(tool.outputSchema.type, 'object');
    assert.equal(tool.outputSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.ok(Array.isArray(tool.outputSchema.oneOf)); assert.ok(Object.keys(tool.outputSchema.$defs).length > 0);
  }
});


test('只读接受关联只含原接受句柄，终态不改写且无效候选不泄露字段',async t=>{
 const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
 const first=/** @type {any} */(await f.application.call('wait_for',{intent:'duration',durationMs:50},request('owned-acceptance')));
 assert.deepEqual(f.application.getAcceptedOperation('owned-acceptance'),first.operation);assert.equal(f.application.getAcceptedOperation('missing'),null);
 await flush();clock.advanceTo(50);await flush();
 assert.deepEqual(f.application.getAcceptedOperation('owned-acceptance'),first.operation);assert.equal(f.bots[0].queue.inspect().retained,1);
 assert.equal(copyAcceptedOperation({ref:'a',state:'completed'}),null);
 assert.equal(copyAcceptedOperation({ref:'a',state:'queued',private:'secret'}),null);
 let traps=0;const proxy=new Proxy({ref:'a',state:'queued'},{getOwnPropertyDescriptor(){traps++;throw Error('trap');}});
 assert.equal(copyAcceptedOperation(proxy),null);assert.equal(traps,0);
 assert.deepEqual(copyAcceptedOperation({ref:'a',state:'queued'}),{ref:'a',state:'queued'});
});
