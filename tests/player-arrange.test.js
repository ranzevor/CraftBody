import test from 'node:test';
import assert from 'node:assert/strict';
import { PlayerToolError, validatePlayerParameters } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { arrangementMessage } from '../src/contracts/arrangement.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

const signal = new AbortController().signal;
/** @param {string} requestKey */
const request = requestKey => ({requestKey, signal});
/** @param {string} code */
const fails = code => (/** @type {unknown} */ error) => error instanceof PlayerToolError && error.code === code;
const flush = () => new Promise(resolve => setImmediate(resolve));
const layout = [{slot:9,count:0},{slot:10,count:2,item:'minecraft:bread',likeSlot:9}];
const facts = {requestedSlots:2,matchedSlots:2,remainingSlots:[],changedSlots:[9,10],sentToServer:true,reason:null,message:null};

/** @param {import('node:test').TestContext} t
 * @param {NonNullable<import('../src/contracts/player-application.js').InventoryActionsPort['prepareArrangement']>} prepareArrangement */
function fixture(t,prepareArrangement) {
  const clock = new FakeClock(), game = playerApplicationFixture({clock}); t.after(game.close);
  Object.assign(game.bots[0],{inventoryActions:{prepareArrangement,
    currentWindowRef:()=>assert.fail('窗口由排列入口绑定'), transfer:async()=>assert.fail('应由排列动作执行')}});
  const {application} = game;
  /** @param {string} key @param {object} [fields] */
  async function arrange(key,fields={}) {
    return /** @type {any} */ (await application.call('manage_inventory',{intent:'arrange',layout,...fields},request(key)));
  }
  /** @param {string} operationRef @param {object} [fields] */
  async function status(operationRef,fields={}) {
    const answer = /** @type {any} */ (await application.call('inspect_operations',{intent:'status',operationRef,...fields},request('read')));
    return answer.data.operation;
  }
  return {clock,game,application,arrange,status};
}

test('排列要求封闭且不重复的目标槽，样本槽必须属于同一布局', () => {
  const full = Array.from({length:90},(_,slot)=>({slot,count:0}));
  for (const targets of [layout,full,[{slot:32766,count:99,item:'bread',likeSlot:32766}],[{slot:0,count:1,item:'stone'}]]) {
    const args = {intent:'arrange',layout:targets,windowRef:'a',timeoutMs:120000};
    const input = validatePlayerParameters(args,'manage_inventory');
    assert.deepEqual(input,args); assert.ok(Object.isFrozen(input.layout) && Object.isFrozen(input.layout[0]));
  }
  for (const invalid of [null,[],[...full,{slot:90,count:0}],{},[null],[{slot:9}], [{slot:-1,count:0}],
    [{slot:32767,count:0}],[{slot:9.5,count:0}],[{slot:9,count:0,item:'bread'}],[{slot:9,count:0,likeSlot:9}],
    [{slot:9,count:1}],[{slot:9,count:1.5,item:'bread'}],[{slot:9,count:100,item:'bread'}],[{slot:9,count:1,item:'Bread'}],
    [{slot:9,count:1,item:'bread',customName:'reserved'}],[{slot:9,count:1,item:'bread',likeSlot:10}],
    [{slot:9,count:0},{slot:9,count:1,item:'bread'}]]) {
    assert.throws(()=>validatePlayerParameters({intent:'arrange',layout:invalid},'manage_inventory'),fails('invalidParameters'));
  }
  for (const args of [{},{layout,windowRef:''},{layout,timeoutMs:1},{layout,timeoutMs:120001},{layout,from:10},{layout,permissions:[]}]) {
    assert.throws(()=>validatePlayerParameters({intent:'arrange',...args},'manage_inventory'),fails('invalidParameters'));
  }
});

test('排列按槽及字段规范化后只受理一次，复用角色与父期限并隔离其他角色', async t => {
  /** @type {unknown[]} */ const calls=[];
  const f = fixture(t,input=>{
    calls.push(input);
    return async context=>{
      calls.push([context.authorizationScope.botRef,context.deadlineMonoMs,context.operationDeadlineMonoMs]);
      return createActionResult('achieved',facts);
    };
  });
  const roles = /** @type {any} */ (await f.application.call('get_game_context',{intent:'roles'},request('roles')));
  const [a,b] = roles.data.roles;
  await assert.rejects(f.arrange('missing',{roleRef:b.roleRef}),fails('actionUnavailable'));
  await assert.rejects(f.arrange('late',{timeoutMs:1001}),fails('invalidParameters'));
  const args = {roleRef:a.roleRef,windowRef:'menu',timeoutMs:400};
  const first = [{likeSlot:9,item:'minecraft:bread',count:2,slot:10},{count:0,slot:9}];
  const accepted = await f.arrange('same',{...args,layout:first});
  first[0].count=3;
  assert.deepEqual(await f.arrange('same',args),accepted); await flush();
  assert.deepEqual(f.application.getAcceptedOperation('same'),accepted.operation);
  await assert.rejects(f.arrange('same',{...args,layout:first}),fails('requestConflict'));
  await assert.rejects(f.arrange('same',{...args,windowRef:'other'}),fails('requestConflict'));
  await assert.rejects(f.status(accepted.operation.ref,{roleRef:b.roleRef}),fails('operationNotFound'));
  assert.deepEqual((await f.status(accepted.operation.ref)).data,facts);
  assert.deepEqual(calls,[{layout,windowRef:'menu'},['A',400,400]]);
});

test('排队先取初态，窗口冲突保留动作原因，待执行项取消或超时不调用执行闭包', async t => {
  let generation=0, prepared=0, executed=0;
  const f = fixture(t,()=>{
    const initial=generation; prepared++;
    return async ()=>{
      executed++; assert.notEqual(initial,generation);
      return createActionResult('unmet',{...facts,matchedSlots:null,changedSlots:[],remainingSlots:null,
        sentToServer:false,reason:'windowChanged',message:'内部状态'});
    };
  });
  await f.application.call('wait_for',{intent:'duration',durationMs:30},request('hold')); await flush();
  const changed = await f.arrange('changed'), pending = await f.arrange('pending'), late = await f.arrange('late',{timeoutMs:20});
  assert.equal(prepared,3); assert.equal(executed,0);
  const operationRef = pending.operation.ref;
  await assert.rejects(f.application.call('control_operations',{intent:'interrupt',operationRef},request('wrong')),fails('operationNotRunning'));
  await f.application.call('control_operations',{intent:'cancel',operationRef},request('cancel'));
  generation++; f.clock.advanceTo(30); await flush();
  const result=await f.status(changed.operation.ref);
  assert.equal(result.outcome,'unmet'); assert.equal(result.data.reason,'windowChanged'); assert.equal(result.data.sentToServer,false);
  assert.equal(result.error.message,arrangementMessage('windowChanged')); assert.equal(result.data.message,result.error.message);
  assert.equal((await f.status(operationRef)).state,'cancelled');
  assert.equal((await f.status(late.operation.ref)).error.code,'BUDGET_EXCEEDED'); assert.equal(executed,1);
});

test('排列入队前读取失败不占用请求号，不将内部错误作为操作结果', async t => {
  let ready=false;
  const f=fixture(t,()=>{
    if (!ready) throw new Error('private');
    return async ()=>createActionResult('unmet',{...facts,matchedSlots:null,changedSlots:[],remainingSlots:[9],
      sentToServer:false,reason:'quantityMismatch',message:null});
  });
  await assert.rejects(f.arrange('retry'),error=>error instanceof PlayerToolError && !error.uncertain &&
    error.code==='actionUnavailable' && !error.message.includes('private'));
  assert.equal(f.game.bots[0].queue.inspect().retained,0);
  ready=true;
  const accepted=await f.arrange('retry'); await flush();
  const result=await f.status(accepted.operation.ref);
  assert.equal(result.data.message,arrangementMessage('quantityMismatch'));
  assert.deepEqual(result.data.remainingSlots,[9]); assert.equal(result.data.matchedSlots,null);
});

test('运行中排列被中断后保留未知槽及发送状态，查询与重放不会重新排列', async t => {
  let prepared=0;
  const f=fixture(t,()=>{
    prepared++;
    return async context=>{
      await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));
      return createActionResult('unknown',{requestedSlots:2,matchedSlots:null,remainingSlots:null,changedSlots:null,
        sentToServer:null,reason:'unconfirmed',message:null});
    };
  });
  const accepted=await f.arrange('running'); await flush();
  const operationRef=accepted.operation.ref;
  await assert.rejects(f.application.call('control_operations',{intent:'cancel',operationRef},request('wrong')),fails('operationAlreadyRunning'));
  await f.application.call('control_operations',{intent:'interrupt',operationRef},request('interrupt')); await flush();
  const stopped=await f.status(operationRef);
  assert.equal(stopped.state,'interrupted'); assert.equal(stopped.outcome,'unknown'); assert.equal(stopped.error.retry,'inspect_first');
  assert.deepEqual(stopped.data,{requestedSlots:2,matchedSlots:null,remainingSlots:null,changedSlots:null,
    sentToServer:null,reason:'unconfirmed',message:arrangementMessage('unconfirmed')});
  assert.deepEqual(await f.arrange('running'),accepted); assert.equal(prepared,1);
});

test('排列部分完成与无需移动的终态在事件和查询中一致', async t => {
  const partial={...facts,requestedSlots:3,matchedSlots:1,remainingSlots:[10,11],reason:'inventoryChanged',message:'内部状态'};
  const unchanged={...facts,sentToServer:false,changedSlots:[]};
  const f=fixture(t,input=>async()=>input.layout.length===3?
    createActionResult('partial',partial):createActionResult('achieved',unchanged));
  const opened=f.application.events.open({botNames:['A']});
  for(const fields of [{layout:[...layout,{slot:11,count:0}]},{layout}]) {
    const moved=fields.layout.length===3;
    const accepted=await f.arrange(moved?'partial':'unchanged',fields); await flush();
    const started=(await opened.subscription?.next())?.value, settled=(await opened.subscription?.next())?.value;
    assert.equal(started.type,'ACTION_STARTED'); assert.equal(settled.type,'ACTION_SETTLED');
    const result=await f.status(accepted.operation.ref);
    assert.deepEqual(settled.data.operation,result);
    assert.equal(result.outcome,moved?'partial':'achieved');
    assert.deepEqual(result.data,moved?{...partial,message:arrangementMessage('inventoryChanged')}:unchanged);
  }
  opened.subscription?.close();
});

test('排列终态拒绝其他意图、越界槽、矛盾计数和内部字段', async t => {
  const invalid=[{waitedMs:10},{...facts,token:'private'},{...facts,changedSlots:[9,9]},{...facts,changedSlots:[9,11]},
    {...facts,requestedSlots:1},{...facts,remainingSlots:[10]},{...facts,matchedSlots:null},{...facts,sentToServer:false}];
  let index=0;
  const f=fixture(t,()=>async()=>createActionResult('achieved',invalid[index++]));
  for (let i=0;i<invalid.length;i++) {
    const accepted=await f.arrange('invalid-'+i); await flush();
    await assert.rejects(f.status(accepted.operation.ref),fails('invalidResult'));
  }
});

test('排列或进食详情异常只影响各自摘要，同页正常操作和原受理引用保持可查', async t => {
  let calls=0;
  const f=fixture(t,()=>async()=>createActionResult('achieved',++calls===1?{waitedMs:10}:calls===2?null:facts));
  const bot=f.game.bots[0];
  Object.assign(bot,{
    inventoryActions:{...bot.inventoryActions,currentWindowRef:()=>null},
    itemActions:{currentWindowGeneration:()=>1,prepareEat:()=>async()=>createActionResult('achieved',{diagnostic:'private'})}
  });
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles')));
  const [a,b]=roles.data.roles;
  const bad=await f.arrange('bad');
  const empty=await f.arrange('missing-data');
  const eat=/** @type {any} */(await f.application.call('use_item',{intent:'eat'},request('eat')));
  const good=await f.arrange('good'); await flush();
  /** @param {string} roleRef */
  async function list(roleRef) {
    const page=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list',roleRef},request('page')));
    assert.equal(page.data.complete,true);
    return /** @type {any[]} */(page.data.operations);
  }
  const page=await list(a.roleRef);
  assert.equal(page.length,4);
  assert.deepEqual(page.find(entry=>entry.ref===good.operation.ref),{ref:good.operation.ref,state:'completed',outcome:'achieved'});
  for(const {operation:{ref}} of [bad,empty,eat]) {
    const summary=page.find(entry=>entry.ref===ref);
    assert.equal(summary.state,'failed'); assert.equal(summary.outcome,'unknown');
    assert.equal(summary.error.code,'INVALID_RESULT'); assert.equal(summary.error.retry,'inspect_first');
    assert.equal(Object.hasOwn(summary,'data'),false);
    await assert.rejects(f.status(ref,{acknowledgeTerminal:true}),fails('invalidResult'));
    await assert.rejects(f.status(ref,{roleRef:b.roleRef}),fails('operationNotFound'));
  }
  assert.doesNotMatch(JSON.stringify(page),/waitedMs|diagnostic|private/);
  assert.deepEqual(await list(b.roleRef),[]);
  assert.deepEqual(await list(a.roleRef),page);
  const recovery=/** @type {any} */(f.application.events.snapshot({botNames:['A']}));
  assert.deepEqual(recovery.snapshot.operations,[{roleRef:a.roleRef,operations:page,nextCursor:null,complete:true}]);
  assert.deepEqual((await f.status(good.operation.ref)).data,facts);
  assert.deepEqual(await f.arrange('bad'),bad); assert.equal(calls,3);
});
