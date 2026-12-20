import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { PlayerToolError, validatePlayerParameters } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { matchesSustain, sustainMessage } from '../src/contracts/sustain.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const item='minecraft:spyglass';

test('已写出但使用位未到不填否，恢复状态与确定的来源和手一致',()=>{
  /** @type {import('../src/contracts/sustain.js').SustainData} */
  const complete={...completed,hand:'main',handStatus:'restored'};
  const waiting={...complete,reason:'unconfirmed',message:sustainMessage('unconfirmed'),waitedMs:0};
  assert.equal(matchesSustain({...waiting,started:false,released:false},'unmet'),false);
  assert.equal(matchesSustain({...waiting,released:false},'partial'),false);
  assert.equal(matchesSustain({...waiting,started:null,released:null},'unknown'),true);
  assert.equal(matchesSustain({...waiting,released:null},'unknown'),true);
  const original={...complete,handStatus:/** @type {const} */('unchanged')};
  assert.equal(matchesSustain(complete,'achieved',{item,currentHand:true}),false);
  assert.equal(matchesSustain(original,'achieved',{item,currentHand:true}),true);
  assert.equal(matchesSustain(complete,'achieved',{item,from:45,hand:'main'}),true);
  assert.equal(matchesSustain(original,'achieved',{item,from:45,hand:'main'}),false);
  assert.equal(matchesSustain({...complete,hand:'off'},'achieved',{item,from:45}),false);
  assert.equal(matchesSustain({...original,hand:'off'},'achieved',{item,from:45}),true);
  assert.equal(matchesSustain(original,'achieved',{item,from:36}),true);
  assert.equal(matchesSustain(complete,'achieved',{item,from:36}),true);
});
const completed={item,hand:'main',sentToServer:true,started:true,released:true,handStatus:'restored',
  waitedMs:40,reason:null,message:null};
test('单意图终态拒绝把望远镜的有效回执当成举盾',()=>{
  const terminal={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved',data:completed};
  assert.throws(()=>validatePlayerResult('use_item',terminal,'defend'));
  assert.doesNotThrow(()=>validatePlayerResult('use_item',terminal,'sustain'));
  assert.doesNotThrow(()=>validatePlayerResult('use_item',{...terminal,data:{...completed,item:'minecraft:shield'}},'defend'));
});

const turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {string} code */
const fails=code=>(/** @type {unknown} */ error)=>error instanceof PlayerToolError&&error.code===code;

/** @typedef {import('../src/contracts/player-application.js').ItemActionsPort} Items */
/** @param {import('node:test').TestContext} t
 * @param {Required<Pick<Items,'prepareSustain'>>&Partial<Pick<Items,'releaseSustainedItem'>>} actions */
function fixture(t,actions){
  const clock=new FakeClock(),game=playerApplicationFixture({clock,maxRetained:24});
  t.after(game.close);
  Object.assign(game.bots[0],{itemActions:{currentWindowGeneration:()=>0,releaseSustainedItem:()=>false,...actions}});
  const signal=new AbortController().signal;
  let sequence=0;
  /** @param {string} name @param {object} input @param {string} [requestKey] */
  async function call(name,input,requestKey='read-'+(++sequence)){
    return /** @type {any} */(await game.application.call(name,input,{requestKey,signal}));
  }
  /** @param {string} key @param {object} [fields] */
  const sustain=(key,fields={})=>call('use_item',{intent:'sustain',item:'spyglass',...fields},key);
  /** @param {string} operationRef @param {object} [fields] */
  const status=async(operationRef,fields={})=>(await call('inspect_operations',{intent:'status',operationRef,...fields})).data.operation;
  /** @param {object} [fields] */
  const release=(fields={})=>call('control_operations',{intent:'release_item',...fields});
  return {clock,application:game.application,call,sustain,status,release};
}

test('持续使用按白名单限定物品，原手与指定来源互斥，时长必须留出收尾时间',async t=>{
  for(const input of [{item:'spyglass'},{item,from:9,hand:'main',durationMs:1},
    {item,from:45,hand:'off',currentHand:false},{item,currentHand:true,durationMs:119999,timeoutMs:120000}]){
    const params=validatePlayerParameters({intent:'sustain',...input},'use_item');
    assert.ok(Object.isFrozen(params));
  }
  assert.throws(()=>validatePlayerParameters({intent:'sustain'},'use_item'),fails('invalidParameters'));
  for(const fields of [{item:'minecraft:bread'},{item:'test:spyglass'},{hand:'both'},
    {from:8},{from:46},{from:9.5},{from:9,currentHand:true},{currentHand:1},{durationMs:0},
    {durationMs:1.5},{durationMs:120000},{timeoutMs:120001},{count:1},{permissions:['itemUse']}]){
    assert.throws(()=>validatePlayerParameters({intent:'sustain',item,...fields},'use_item'),fails('invalidParameters'));
  }
  const f=fixture(t,{prepareSustain:()=>assert.fail('无效期限不能准备动作')});
  for(const fields of [{durationMs:100,timeoutMs:100},{durationMs:101,timeoutMs:100},{durationMs:1000},{timeoutMs:1001}]){
    await assert.rejects(f.sustain('budget',fields),fails('invalidParameters'));
    assert.equal(f.application.getAcceptedOperation('budget'),null);
  }
});

test('举盾默认持续一秒，持续使用可显式选盾，两个意图不共享同一个请求',async t=>{
  /** @type {import('../src/contracts/sustain.js').SustainRequest[]} */const calls=[];
  const f=fixture(t,{prepareSustain:request=>{
    calls.push(request);
    return async()=>createActionResult('achieved',{...completed,item:request.item,
      hand:'off',handStatus:'unchanged',waitedMs:request.durationMs??300});
  }});
  const defense={intent:'defend',hand:'off',currentHand:true};
  assert.deepEqual(validatePlayerParameters(defense,'use_item'),{...defense,durationMs:1000});
  for(const fields of [{item:'spyglass'},{from:9},{durationMs:0},{durationMs:2.5}])
    assert.throws(()=>validatePlayerParameters({...defense,...fields},'use_item'),fails('invalidParameters'));
  await assert.rejects(f.call('use_item',defense,'too-long'),fails('invalidParameters'));
  const args={...defense,durationMs:350},first=await f.call('use_item',args,'shield');
  assert.equal(first.kind,'accepted');await turn();
  assert.equal((await f.status(first.operation.ref)).data.item,'minecraft:shield');
  assert.deepEqual(await f.call('use_item',args,'shield'),first);
  await assert.rejects(f.sustain('shield',{hand:'off',item:'shield',durationMs:350,currentHand:true}),fails('requestConflict'));
  const ongoing=await f.sustain('hold',{hand:'off',item:'shield'});await turn();
  assert.equal((await f.status(ongoing.operation.ref)).outcome,'achieved');
  assert.deepEqual(calls,[{hand:'off',item:'minecraft:shield',currentHand:true,durationMs:350},
    {hand:'off',item:'minecraft:shield'}]);
  assert.equal(matchesSustain({...completed,hand:'main',handStatus:'restored'},'achieved',{item:'minecraft:shield'}),false);
});

test('持续使用按角色排队，短名和全名复用同一回执，等待时间计入父期限',async t=>{
  /** @type {unknown[]} */const starts=[];
  let prepared=0;
  const f=fixture(t,{prepareSustain:input=>{
    prepared++;
    return async context=>{
      starts.push([input,context.authorizationScope.botRef,context.deadlineMonoMs,context.operationDeadlineMonoMs]);
      await context.clock.waitUntil(context.clock.nowMonoMs()+40,context.signal);
      return createActionResult('achieved',completed);
    };
  }});
  const [a,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  await assert.rejects(f.sustain('missing',{roleRef:b.roleRef}),fails('actionUnavailable'));
  await f.call('wait_for',{intent:'duration',durationMs:30});await turn();
  const fields={from:45,hand:'main',durationMs:40};
  const args={...fields,roleRef:a.roleRef,timeoutMs:120};
  const first=await f.sustain('use',args),operationRef=first.operation.ref;
  assert.equal(first.kind,'accepted');assert.equal((await f.status(operationRef)).state,'queued');
  assert.deepEqual(await f.sustain('use',{...args,item}),first);
  assert.deepEqual(f.application.getAcceptedOperation('use'),first.operation);
  await assert.rejects(f.sustain('use',{...args,hand:'off'}),fails('requestConflict'));
  await assert.rejects(f.status(operationRef,{roleRef:b.roleRef}),fails('operationNotFound'));
  assert.equal((await f.release({operationRef})).data.changed,false);
  assert.equal(starts.length,0);
  f.clock.advanceTo(30);await turn();
  assert.equal((await f.status(operationRef)).state,'running');
  f.clock.advanceTo(70);await turn();
  const done=await f.status(operationRef);
  assert.deepEqual([done.state,done.outcome,done.data],['completed','achieved',completed]);
  assert.deepEqual(await f.sustain('use',args),first);
  assert.equal(prepared,1);assert.deepEqual(starts,[[{item,...fields},'A',120,120]]);
});

test('未指定使用时长也受父期限约束，排队中到期不会开始使用',async t=>{
  let starts=0;
  const f=fixture(t,{prepareSustain:()=>async()=>{starts++;return createActionResult('achieved',completed);}});
  await f.call('wait_for',{intent:'duration',durationMs:30});await turn();
  const {operation}=await f.sustain('expire',{timeoutMs:20});
  f.clock.advanceTo(30);await turn();
  assert.equal((await f.status(operation.ref)).error.code,'BUDGET_EXCEEDED');
  assert.equal(starts,0);
});

test('未指定时长时，释放只唤醒本角色指定手的原动作，不取消队列上下文',async t=>{
  let active='',wake=()=>{},released=0,aborted=false;
  const f=fixture(t,{
    prepareSustain:()=>async context=>{
      active=context.operationRef;
      const start=context.clock.nowMonoMs();
      await new Promise(resolve=>{
        wake=()=>resolve(undefined);
        context.signal.addEventListener('abort',wake,{once:true});
      });
      context.signal.removeEventListener('abort',wake);
      aborted=context.signal.aborted;
      return createActionResult('achieved',{...completed,hand:'off',handStatus:'unchanged',waitedMs:context.clock.nowMonoMs()-start});
    },
    releaseSustainedItem:(ref,hand)=>{
      if(!active||ref!==active||hand!=='off')return false;
      active='';released++;wake();return true;
    }
  });
  const [,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  const {operation}=await f.sustain('held',{hand:'off',currentHand:true});await turn();
  const operationRef=operation.ref;
  await assert.rejects(f.release({operationRef,roleRef:b.roleRef,hand:'off'}),fails('operationNotFound'));
  assert.equal((await f.release({operationRef,hand:'main'})).data.changed,false);
  f.clock.advanceTo(85);await turn();
  assert.equal((await f.status(operationRef)).state,'running');assert.equal(released,0);
  const stop=await f.release({operationRef,hand:'off'});await turn();
  assert.equal(stop.data.changed,true);assert.equal(stop.data.targetOperation.ref,operationRef);
  assert.equal(released,1);assert.equal(aborted,false);
  const done=await f.status(operationRef);
  assert.deepEqual([done.state,done.outcome,done.data],['completed','achieved',
    {...completed,hand:'off',handStatus:'unchanged',waitedMs:85}]);
  assert.equal((await f.release({operationRef,hand:'off'})).data.changed,false);
  assert.equal(released,1);
});

test('持续使用回读拒绝错物品、错手、未确认释放、未还原和额外字段冒充完成',async t=>{
  /** @type {object} */let facts=completed;
  const f=fixture(t,{prepareSustain:()=>async()=>createActionResult('achieved',facts)});
  const bad=[{item:'minecraft:bread'},{hand:'off'},{sentToServer:false},{started:false},{released:false},
    {released:null},{handStatus:'changed'},{handStatus:'unknown'},{waitedMs:-1},{waitedMs:120001},
    {reason:'cancelled'},{internalSource:'fixture'}];
  for(const [index,change] of bad.entries()){
    facts={...completed,...change};
    const {operation}=await f.sustain('bad-'+index,{hand:'main',durationMs:40});await turn();
    await assert.rejects(f.status(operation.ref),fails('invalidResult'),JSON.stringify(change));
  }
});
