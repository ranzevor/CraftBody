import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { getPlayerToolSpecs, PlayerToolError, validatePlayerParameters } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { matchesRod, fishingProgress, fishingResult, rodFacts, rodResult } from '../src/contracts/fishing.js';
import { noPickup, noProcessing } from '../src/contracts/pickup.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/player-application.js').ItemActionsPort} Items */
/** @typedef {import('../src/contracts/fishing.js').FishingRequest} Request */
/** @typedef {Request['intent']} Intent */
const turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {string} code */
const fails=code=>(/** @type {unknown} */ error)=>error instanceof PlayerToolError&&error.code===code;
/** @param {Intent} intent */
const tool=intent=>intent==='fish'?'collect_resources':'use_item';
const water={x:13,y:64,z:-8};
const cod='minecraft:cod';

/** @param {Request} input */
function complete(input){
  if(input.intent==='fish')return fishingResult(input,null,{casts:1,bites:1,reels:1,stored:input.count,
    matched:input.count,loot:input.item??cod,sent:true,uncertain:false});
  return rodResult({...rodFacts(input),hand:input.hand??'main',sentToServer:true,started:true,
    released:input.intent==='reel'},null);
}

/** @param {import('node:test').TestContext} t
 * @param {Required<Pick<Items,'prepareFishing'>>&Pick<Items,'releaseFishing'>} actions */
function fixture(t,actions){
  const clock=new FakeClock(),game=playerApplicationFixture({clock,maxRetained:32});
  t.after(game.close);
  let generation=0,serial=0;
  /** @type {string|null} */let windowRef=null;
  Object.assign(game.bots[0],{itemActions:{currentWindowGeneration:()=>generation,...actions},
    inventoryActions:{currentWindowRef:()=>windowRef}});
  const signal=new AbortController().signal;
  /** @param {string} name @param {object} args @param {string} [requestKey] */
  const call=async(name,args,requestKey='call-'+(++serial))=>
    /** @type {any} */(await game.application.call(name,args,{requestKey,signal}));
  /** @param {Intent} intent @param {string} key @param {object} [fields] */
  const start=(intent,key,fields={})=>call(tool(intent),{intent,...fields},key);
  /** @param {string} operationRef @param {object} [fields] */
  const status=async(operationRef,fields={})=>(await call('inspect_operations',{intent:'status',operationRef,...fields})).data.operation;
  return {clock,application:game.application,call,start,status,replace:()=>{generation++;},
    switchWindow:()=>{windowRef=windowRef===null?'container':null;}};
}

test('抛竿、收竿和完整钓鱼只接收各自字段，水面坐标成组，已有手持与来源互斥',()=>{
  const specs=getPlayerToolSpecs(),ajv=new Ajv2020({strict:true});
  /** @param {string} name */
  function schema(name){
    const spec=specs.find(row=>row.name===name);assert.ok(spec);
    return ajv.compile(spec.inputSchema);
  }
  const use=schema('use_item'),fish=schema('collect_resources');
  for(const intent of /** @type {const} */(['cast','fish'])){
    const name=tool(intent),accepts=intent==='cast'?use:fish;
    for(const fields of [{},{...water,hand:'main',from:9},{currentHand:false,from:45},{currentHand:true,hand:'off'}]){
      assert.ok(accepts({intent,...fields}),JSON.stringify(accepts.errors));
      assert.ok(Object.isFrozen(validatePlayerParameters({intent,...fields},name)));
    }
    for(const fields of [{x:1},{y:1,z:2},{...water,z:0.5},{...water,x:30000000},{...water,y:-2049},
      {hand:'both'},{from:8},{from:46},{from:9.5},{currentHand:true,from:10},{currentHand:'true'},{entityRef:'foreign'}]){
      assert.equal(accepts({intent,...fields}),false,JSON.stringify(fields));
      assert.throws(()=>validatePlayerParameters({intent,...fields},name),fails('invalidParameters'));
    }
  }
  assert.ok(fish({intent:'fish',item:'cod',count:64,maxCasts:1}),JSON.stringify(fish.errors));
  assert.ok(use({intent:'reel',hand:'off'}),JSON.stringify(use.errors));
  assert.deepEqual(validatePlayerParameters({intent:'fish'},'collect_resources'),{intent:'fish',count:1,maxCasts:1});
  assert.deepEqual(validatePlayerParameters({intent:'fish',item:'cod',count:64},'collect_resources'),
    {intent:'fish',item:cod,count:64,maxCasts:64});
  assert.deepEqual(validatePlayerParameters({intent:'reel',hand:'off'},'use_item'),{intent:'reel',hand:'off'});
  for(const fields of [{count:0},{count:65},{count:1.5},{maxCasts:0},{maxCasts:65},{item:'Cod'},{strictQuantity:true}]){
    assert.equal(fish({intent:'fish',...fields}),false);
    assert.throws(()=>validatePlayerParameters({intent:'fish',...fields},'collect_resources'),fails('invalidParameters'));
  }
  for(const fields of [{item:'fishing_rod'},{count:1},{maxCasts:1},{durationMs:1}]){
    assert.equal(use({intent:'cast',...fields}),false);
    assert.equal(use({intent:'reel',...fields}),false);
    assert.throws(()=>validatePlayerParameters({intent:'cast',...fields},'use_item'),fails('invalidParameters'));
    assert.throws(()=>validatePlayerParameters({intent:'reel',...fields},'use_item'),fails('invalidParameters'));
  }
  for(const fields of [water,{currentHand:true},{from:45}]){
    assert.equal(use({intent:'reel',...fields}),false);
    assert.throws(()=>validatePlayerParameters({intent:'reel',...fields},'use_item'),fails('invalidParameters'));
  }
});

test('双角色隔离，短物品名与默认数量归一后复用排队回执，父期限覆盖等待',async t=>{
  /** @type {Request[]} */const prepared=[];
  /** @type {unknown[]} */const starts=[];
  const f=fixture(t,{prepareFishing:input=>{
    prepared.push(input);
    return async context=>{
      starts.push([context.authorizationScope.botRef,context.deadlineMonoMs,context.operationDeadlineMonoMs]);
      await context.clock.waitUntil(context.clock.nowMonoMs()+40,context.signal);
      return complete(input);
    };
  }});
  const [a,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  await assert.rejects(f.start('fish','missing',{roleRef:b.roleRef}),fails('actionUnavailable'));
  await f.call('wait_for',{intent:'duration',durationMs:30});await turn();
  const fields={...water,roleRef:a.roleRef,from:45,hand:'off',item:'cod',timeoutMs:120};
  const first=await f.start('fish','trip',fields),ref=first.operation.ref;
  assert.equal(first.kind,'accepted');assert.equal((await f.status(ref)).state,'queued');
  assert.deepEqual(await f.start('fish','trip',{...fields,item:cod,count:1,maxCasts:1}),first);
  assert.deepEqual(f.application.getAcceptedOperation('trip'),first.operation);
  await assert.rejects(f.start('fish','trip',{...fields,maxCasts:2}),fails('requestConflict'));
  await assert.rejects(f.start('fish','trip',{...fields,x:12}),fails('requestConflict'));
  await assert.rejects(f.status(ref,{roleRef:b.roleRef}),fails('operationNotFound'));
  assert.equal(starts.length,0);assert.equal(prepared.length,1);
  assert.deepEqual(prepared[0],{intent:'fish',target:water,hand:'off',from:45,currentHand:undefined,item:cod,count:1,maxCasts:1});
  assert.ok(Object.isFrozen(prepared[0])&&Object.isFrozen(prepared[0].target));
  f.clock.advanceTo(30);await turn();
  assert.equal((await f.status(ref)).state,'running');
  f.clock.advanceTo(70);await turn();
  const result=await f.status(ref);
  assert.deepEqual([result.state,result.outcome,result.data.unit,result.data.item,result.data.storedCount],
    ['completed','achieved','fish',cod,1]);
  assert.deepEqual(await f.start('fish','trip',fields),first);
  assert.deepEqual(starts,[['A',120,120]]);assert.equal(prepared.length,1);
});

test('抛竿和收竿分开受理，同键重放不执行第二次，回执明确浮漂是否已收回',async t=>{
  /** @type {Request[]} */const runs=[];
  const f=fixture(t,{prepareFishing:input=>async()=>{runs.push(input);return complete(input);}});
  const fields={currentHand:true,hand:'off',...water};
  const cast=await f.start('cast','line',fields);await turn();
  const first=await f.status(cast.operation.ref);
  assert.equal(first.outcome,'achieved');assert.equal(first.data.item,'minecraft:fishing_rod');
  assert.deepEqual([first.data.hand,first.data.started,first.data.released],['off',true,false]);
  assert.deepEqual(await f.start('cast','line',fields),cast);
  await assert.rejects(f.start('reel','line',{hand:'off'}),fails('requestConflict'));
  const reel=await f.start('reel','retrieve',{hand:'off'});await turn();
  const last=await f.status(reel.operation.ref);
  assert.deepEqual([last.outcome,last.data.hand,last.data.started,last.data.released],['achieved','off',true,true]);
  assert.deepEqual(await f.start('reel','retrieve',{hand:'off'}),reel);
  assert.deepEqual(runs.map(r=>[r.intent,r.target,r.currentHand,r.hand]),[['cast',water,true,'off'],['reel',null,undefined,'off']]);
});

test('排队期间窗口引用变化或同号换代阻止执行，过期后也不抛竿',async t=>{
  let runs=0;
  const f=fixture(t,{prepareFishing:input=>async()=>{runs++;return complete(input);}});
  for(const intent of /** @type {const} */(['cast','reel','fish'])){
    await f.call('wait_for',{intent:'duration',durationMs:30});await turn();
    const {operation}=await f.start(intent,'queued-'+intent);await turn();
    assert.equal((await f.status(operation.ref)).state,'queued');
    if(intent==='reel')f.switchWindow();else f.replace();
    f.clock.advanceTo(f.clock.nowMonoMs()+30);await turn();
    const result=await f.status(operation.ref);
    assert.equal(result.outcome,'unmet');assert.equal(result.data.sentToServer,false);
    if(intent==='fish')assert.equal(result.data.confirmedCount,0);
    else assert.equal(result.data.reason,'stale');
    if(intent==='reel')f.switchWindow();
  }
  await f.call('wait_for',{intent:'duration',durationMs:30});await turn();
  const expired=await f.start('fish','expired',{timeoutMs:20});
  f.clock.advanceTo(f.clock.nowMonoMs()+30);await turn();
  assert.equal((await f.status(expired.operation.ref)).error.code,'BUDGET_EXCEEDED');assert.equal(runs,0);
  const fresh=await f.start('cast','fresh');await turn();
  assert.equal((await f.status(fresh.operation.ref)).outcome,'achieved');assert.equal(runs,1);
});

test('提前收竿只能命中本角色正在等待的钓鱼动作，不以取消父动作代替收竿',async t=>{
  let active='',resume=()=>{},aborted=false,releases=0;
  const f=fixture(t,{
    prepareFishing:input=>async context=>{
      active=context.operationRef;
      await new Promise(resolve=>{
        resume=()=>resolve(undefined);
        context.signal.addEventListener('abort',resume,{once:true});
      });
      context.signal.removeEventListener('abort',resume);
      aborted=context.signal.aborted;
      return fishingResult(input,'released',{...fishingProgress(),casts:1,reels:1,sent:true});
    },
    releaseFishing:(ref,hand)=>{
      if(!active||active!==ref||hand!=='off')return false;
      active='';releases++;resume();return true;
    }
  });
  const [,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  const {operation}=await f.start('fish','waiting',{hand:'off',currentHand:true});await turn();
  const stop={intent:'release_item',operationRef:operation.ref,hand:'off'};
  await assert.rejects(f.call('control_operations',{...stop,roleRef:b.roleRef}),fails('operationNotFound'));
  assert.equal((await f.call('control_operations',{...stop,hand:'main'})).data.changed,false);
  assert.equal((await f.status(operation.ref)).state,'running');
  const released=await f.call('control_operations',stop);await turn();
  assert.equal(released.data.changed,true);assert.equal(released.data.targetOperation.ref,operation.ref);
  const result=await f.status(operation.ref);
  assert.deepEqual([result.outcome,result.data.confirmedCount,result.data.storedCount,result.data.remainingCount],
    ['partial',0,0,1]);
  assert.equal(aborted,false);assert.equal(releases,1);
  assert.equal((await f.call('control_operations',stop)).data.changed,false);
});

test('非目标鱼获只增加已入包数，未确认入包时保留未知，零咬钩不能计入收获',async t=>{
  let mode='other';
  const f=fixture(t,{prepareFishing:input=>async()=>fishingResult(input,mode==='unknown'?'unconfirmed':'limit',{
    casts:1,bites:mode==='none'?0:1,reels:1,stored:mode==='unknown'?null:1,
    matched:0,loot:'minecraft:salmon',sent:true,uncertain:mode==='unknown'
  })});
  const fields={item:'cod',count:2,maxCasts:1};
  const partial=await f.start('fish','other',fields);await turn();
  const result=await f.status(partial.operation.ref);
  assert.deepEqual([result.outcome,result.data.item,result.data.requestedCount,result.data.storedCount,
    result.data.confirmedCount,result.data.remainingCount],['partial',cod,2,1,0,2]);
  mode='unknown';
  const pending=await f.start('fish','unknown',fields);await turn();
  const unresolved=await f.status(pending.operation.ref);
  assert.equal(unresolved.outcome,'unknown');assert.equal(unresolved.data.storedCount,null);
  mode='none';
  const bad=await f.start('fish','impossible',fields);await turn();
  await assert.rejects(f.status(bad.operation.ref),fails('invalidResult'));
});

const castFacts={item:'minecraft:fishing_rod',hand:'main',handStatus:'unchanged',sentToServer:true,
  started:true,released:false,waitedMs:0,reason:null,message:null};
const catchFacts={...noPickup,...noProcessing,unit:'fish',item:cod,requestedCount:1,confirmedCount:1,storedCount:1,
  extraCount:0,remainingCount:0,finalCount:null,sentToServer:true,message:'已确认抛竿 1 次、咬钩 1 次、收竿 1 次。'};

test('公开终态区分抛竿、收竿、持续使用和普通拾取',()=>{
  const result={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved'};
  const cast={...result,data:castFacts},reel={...result,data:{...castFacts,released:true}};
  assert.doesNotThrow(()=>validatePlayerResult('use_item',cast,'cast'));
  assert.doesNotThrow(()=>validatePlayerResult('use_item',reel,'reel'));
  assert.throws(()=>validatePlayerResult('use_item',cast,'reel'));
  assert.throws(()=>validatePlayerResult('use_item',reel,'cast'));
  assert.throws(()=>validatePlayerResult('use_item',cast,'sustain'));
  const request=/** @type {const} */({intent:'cast',target:null,count:1,maxCasts:1});
  const data={...rodFacts(request),started:true,reason:'notSent',message:'未发出鱼竿操作，请检查角色状态。'};
  assert.equal(matchesRod(data,'unmet',request),false);
  assert.equal(matchesRod({...data,started:false},'unmet',request),true);
  const caught={...result,data:catchFacts};
  assert.doesNotThrow(()=>validatePlayerResult('collect_resources',caught,'fish'));
  assert.throws(()=>validatePlayerResult('collect_resources',caught,'items'));
});

test('钓鱼回读拒绝与原手、来源、抛竿上限、目标和入包事实矛盾的成功回执',async t=>{
  /** @type {object} */let facts=castFacts;
  const f=fixture(t,{prepareFishing:()=>async()=>createActionResult('achieved',facts)});
  /** @type {[Intent,object,object][]} */
  const bad=[
    ['cast',{hand:'off'},castFacts],
    ['cast',{from:9},castFacts],
    ['cast',{currentHand:true},{...castFacts,handStatus:'changed'}],
    ['cast',{},{...castFacts,released:true}],
    ['cast',{},{...castFacts,item:'minecraft:spyglass'}],
    ['reel',{},castFacts],
    ['reel',{},{...castFacts,released:true,started:false}],
    ['fish',{item:'salmon'},catchFacts],
    ['fish',{count:2},catchFacts],
    ['fish',{item:'cod'},{...catchFacts,storedCount:2}],
    ['fish',{item:'cod',maxCasts:2},{...catchFacts,message:'已确认抛竿 2 次、咬钩 2 次、收竿 2 次。'}],
    ['fish',{maxCasts:1},{...catchFacts,message:'已确认抛竿 2 次、咬钩 2 次、收竿 2 次。'}],
    ['fish',{},{...catchFacts,storedCount:null}],
    ['fish',{},{...catchFacts,storedCount:0}],
    ['fish',{},{...catchFacts,remainingCount:1}],
    ['fish',{},{...catchFacts,storedCount:2}],
    ['fish',{},{...catchFacts,internalSource:'private'}]
  ];
  for(const [index,[intent,fields,invalid]] of bad.entries()){
    facts=invalid;
    const {operation}=await f.start(intent,'bad-'+index,fields);await turn();
    await assert.rejects(f.status(operation.ref),fails('invalidResult'),'回执 '+index);
  }
  facts={...catchFacts,storedCount:2,message:'已确认抛竿 2 次、咬钩 2 次、收竿 2 次。'};
  const mixed=await f.start('fish','different-catches',{item:'cod',maxCasts:2});await turn();
  assert.equal((await f.status(mixed.operation.ref)).data.confirmedCount,1);
  facts={...castFacts,handStatus:'changed'};
  const valid=await f.start('cast','equipped',{from:9,hand:'main'});await turn();
  assert.equal((await f.status(valid.operation.ref)).data.handStatus,'changed');
});
