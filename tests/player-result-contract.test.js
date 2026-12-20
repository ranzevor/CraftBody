import test from 'node:test';
import { PassThrough } from 'node:stream';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import assert from 'node:assert/strict';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { copyAcceptedOperation, playerOutputSchema, playerIntentOutputSchema } from '../src/contracts/player-results.js';
import { compilePublishedPlayerSchema } from './helpers/publishedPlayerSchema.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { prepareOperationResults,validatePlayerResult } from '../src/application/playerResults.js';
const signal = new AbortController().signal;
const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

test('首次操作详情、停止和释放直接使用连接前的校验器，不能混用其他意图的结果',t=>{
  prepareOperationResults();
  const clock=new FakeClock(),game=playerApplicationFixture({clock});
  const server=createMcpStdioServer({application:game.application,input:new PassThrough(),output:new PassThrough(),clock});
  t.after(async()=>{await server.dispose();await game.close();});
  const compile=t.mock.method(Ajv2020.prototype,'compile',()=>assert.fail('实时动作中不应再编译操作校验器'));
  try{
    prepareOperationResults();
    const target={kind:'result',outcome:'not_applicable',data:{targetOperation:null,changed:false}};
    const stopped={kind:'result',outcome:'not_applicable',data:{stopped:false,stoppedDirectInput:false,
      cancelledQueuedCount:0,interruptedOperation:null,message:'当前没有移动。'}};
    const status={kind:'result',outcome:'achieved',data:{operation:{ref:'a',state:'running'},acknowledged:false}};
    const page={kind:'result',outcome:'achieved',data:{operations:[],nextCursor:null,complete:true}};
    // stdio 在应用逐意图校验后还会按整个工具的输出 Schema 再校验一次。
    assert.deepEqual(validatePlayerResult('control_operations',target),target);
    assert.deepEqual(validatePlayerResult('inspect_operations',status),status);
    assert.deepEqual(validatePlayerResult('inspect_operations',page),page);
    for(const intent of ['cancel','interrupt','release_item','stop_behavior']){
      assert.deepEqual(validatePlayerResult('control_operations',target,intent),target);
      assert.throws(()=>validatePlayerResult('control_operations',stopped,intent),/契约/);
    }
    assert.deepEqual(validatePlayerResult('control_operations',stopped,'stop_motion'),stopped);
    assert.deepEqual(validatePlayerResult('inspect_operations',status,'status'),status);
    assert.deepEqual(validatePlayerResult('inspect_operations',page,'list'),page);
    assert.throws(()=>validatePlayerResult('inspect_operations',status,'list'),/契约/);
    assert.throws(()=>validatePlayerResult('inspect_operations',page,'status'),/契约/);
    const completed={kind:'result',operation:{ref:'a',state:'completed'},outcome:'achieved'};
    const walk={...completed,data:{arrived:true,position:{x:8,y:17,z:5},sentToServer:true,message:null}};
    const wait={...completed,data:{waitedMs:1}};
    const rejected={kind:'rejected',error:{code:'INVALID_ARGUMENT',message:'参数有误。',retry:'never'}};
    assert.deepEqual(validatePlayerResult('wait_for',wait,'duration'),wait);
    assert.throws(()=>validatePlayerResult('wait_for',walk,'duration'),/契约/);
    for(const intent of ['reach','follow','flee','patrol']){
      assert.deepEqual(validatePlayerResult('navigate',walk,intent),walk);
      assert.deepEqual(validatePlayerResult('navigate',rejected,intent),rejected);
      assert.throws(()=>validatePlayerResult('navigate',wait,intent),/契约/);
      assert.throws(()=>validatePlayerResult('navigate',target,intent),/契约/);
    }
    assert.throws(()=>validatePlayerResult('wait_for',target,'duration'),/契约/);
    for(const [tool,intent] of [['control_operations','clear_pending'],['observe_world','route_preview'],
      ['operate_block','interact'],['access_object','open'],['operate_workstation','craft'],
      ['operate_workstation','smelt'],['operate_workstation','collect']]){
      assert.deepEqual(validatePlayerResult(tool,rejected,intent),rejected);
      assert.throws(()=>validatePlayerResult(tool,walk,intent),/契约/);
    }
    assert.equal(compile.mock.callCount(),0);
  }finally{compile.mock.restore();}
});

test('操作查询和控制的目录 Schema 均保留逐意图的必填字段、坐标和终态条件',()=>{
  const op={ref:'a',state:'completed',outcome:'achieved'};
  const point={x:1.5,y:2,z:3},facts={arrived:true,sentToServer:true,position:point,message:null};
  for(const [tool,intent] of /** @type {const} */([['inspect_operations','status'],['control_operations','interrupt']])){
    const published=compilePublishedPlayerSchema(playerOutputSchema(tool));
    const specific=compilePublishedPlayerSchema(playerIntentOutputSchema(tool,intent));
    /** @param {object} operation @param {boolean} valid */
    function verify(operation,valid){
      const data=intent==='status'?{operation,acknowledged:false}:{targetOperation:operation,changed:false};
      const value={kind:'result',outcome:intent==='status'?'achieved':'not_applicable',data};
      assert.equal(specific(value),valid,JSON.stringify(operation));
      assert.equal(published(value),valid,JSON.stringify(operation));
    }
    verify({...op,data:facts},true);
    verify({...op,state:'failed',outcome:'unmet',data:{...facts,position:null,arrived:false,sentToServer:false}},true);
    verify(op,false);
    verify({...op,state:'running',data:facts},false);
    verify({...op,state:'cancelled',outcome:'unmet',data:facts},false);
    verify({...op,outcome:'partial',data:facts},false);
    verify({...op,data:{...facts,diagnostic:'private'}},false);
    for(const position of [{x:1,y:2},{x:1,y:2,Z:3},{x:1,y:2,'z\n':3},{...point,x:'1'},{...point,more:4}]){
      verify({...op,data:{...facts,position}},false);
    }
  }
});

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

test('纯观察不会产生动作受理引用，未知回执只保留可用于查询的错误，操作读取保留过期错误',()=>{
  const operation={ref:'other',state:'queued'};
  const base={kind:'result',outcome:'unknown',error:{code:'BUDGET_EXCEEDED',retry:'inspect_first',message:'等待超时。'}};
  for(const [name,intent] of [['get_game_context','player'],['observe_world','build_preview'],['read_content','chat'],
    ['inspect_inventory','window'],['query_rules','items']]){
    const check=compilePublishedPlayerSchema(playerOutputSchema(name));
    const specific=new Ajv2020({strict:true}).compile(playerIntentOutputSchema(name,intent));
    for(const rule of [check,specific]){
      assert.equal(rule(base),true,name);
      assert.equal(rule({...base,operation}),false,name);
      assert.equal(rule({...base,error:{...base.error,retry:'safe'}}),false,name);
      for(const code of ['OPERATION_EXPIRED','OPERATION_NOT_RUNNING','EFFECT_UNCONFIRMED','SESSION_CLOSING','ACTION_FAILED'])
        assert.equal(rule({...base,error:{...base.error,code}}),false,code+' '+name);
      for(const code of ['CANCELLED','OBSERVATION_UNAVAILABLE','CURSOR_EXPIRED','SESSION_CHANGED','ROLE_REQUIRED','INVALID_RESULT'])
        assert.equal(rule({...base,error:{...base.error,code}}),true,code+' '+name);
    }
    assert.throws(()=>validatePlayerResult(name,{...base,operation},intent));
  }
  assert.doesNotThrow(()=>validatePlayerResult('inspect_operations',{kind:'rejected',
    error:{...base.error,code:'OPERATION_EXPIRED'}},'status'));
  assert.doesNotThrow(()=>validatePlayerResult('use_item',{...base,operation},'eat'));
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
