import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { entityResult, initialEntity, matchesEntity } from '../src/contracts/entity-care.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/entity-care.js').EntityRequest} Request */
/** @typedef {import('../src/contracts/entity-care.js').EntityData} Data */
/** @typedef {import('../src/contracts/action-result.js').ActionResult} Action */
/** @typedef {NonNullable<import('../src/contracts/player-application.js').OwnedPlayerBot['entityActions']>} Actions */
const tool='interact_entity';
const kinds=/** @type {const} */(['care','equipment','display']);
const species={care:'sheep',equipment:'pig',display:'glow_item_frame'};
const items={care:'minecraft:shears',equipment:'minecraft:saddle',display:'minecraft:apple'};
/** @param {typeof kinds[number]} intent */
const args=intent=>intent==='display'?{intent,item:'apple'}:{intent};

test('剪羊毛、装鞍和放入展示框的公开参数与运行时一致，精确目标和寻找条件互斥',()=>{
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(row=>row.name===tool);assert.ok(spec);
    const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
    /** @param {object} input */
    function reject(input){
      assert.equal(accepts(input),false,JSON.stringify(input));
      assert.throws(()=>validatePlayerParameters(input,tool),{code:'invalidParameters'});
    }
    for(const intent of kinds){
      const base=args(intent),nearest=species[intent],entityRef='目'.repeat(64);
      for(const fields of [{},{entityRef,hand:'main',from:9},{nearest,radius:16,hand:'off',from:45,currentHand:false},
        {radius:1,fixedPosition:true,currentHand:true,timeoutMs:120000}]){
        const input={...base,...fields};
        assert.ok(accepts(input),JSON.stringify(accepts.errors));
        const result=validatePlayerParameters(input,tool);
        assert.ok(Object.isFrozen(result));
        assert.deepEqual(result,intent==='display'?{...input,item:items.display}:input);
      }
      for(const fields of [{entityRef,nearest},{entityRef,radius:3},{entityRef:''},{entityRef:entityRef+'长'},
        {nearest:intent==='care'?'pig':'sheep'},{radius:0},{radius:17},{radius:1.5},{from:8},{from:46},
        {from:9,currentHand:true},{hand:'both'},{currentHand:1},{fixedPosition:'true'},{entityId:42},{count:2}])
        reject({...base,...fields});
      if(intent!=='display')reject({...base,item:items[intent]});
    }
    reject({intent:'display'});
    for(const item of ['stone','apple','dirt','bread','torch','poppy','wheat','carrot']){
      for(const name of [item,'minecraft:'+item]){
        const input={intent:'display',nearest:'item_frame',item:name};
        assert.ok(accepts(input));assert.deepEqual(validatePlayerParameters(input,tool),{...input,item:'minecraft:'+item});
      }
    }
    for(const item of ['saddle','minecraft:shears','wheat_seeds','other:apple','Apple'])reject({intent:'display',item});
  }
});

/** @param {Request} request @returns {Data} */
function success(request){
  const hand=request.hand??'main',shearing=request.intent==='care';
  const swapped=request.from!==undefined&&(hand==='off'?request.from!==45:request.from<36||request.from===45);
  return {...initialEntity(request),entityRef:request.entityRef??'visible',sentToServer:true,changed:true,confirmedCount:1,
    consumedCount:shearing?0:1,durabilityUsed:shearing?1:0,hand,handStatus:swapped?'restored':'unchanged'};
}

/** @param {import('node:test').TestContext} t @param {(input:Request)=>Action} [execute] */
function fixture(t,execute=input=>entityResult(success(input),null)){
  const clock=new FakeClock(),game=playerApplicationFixture({clock,maxRetained:32});
  t.after(game.close);
  let generation=1,serial=0;
  /** @type {string|null} */let opened=null;
  /** @type {Request[]} */const prepared=[];
  /** @type {string[]} */const runs=[];
  const resolveVisible=()=>({entityRef:'visible',id:8,incarnation:2,species:'minecraft:sheep'});
  const list=()=>assert.fail('测试端口不执行实体搜索');
  /** @type {Actions} */const entityActions={prepare(input){
    prepared.push(input);
    return async(context,observations)=>{
      assert.equal(observations.resolve,resolveVisible);assert.equal(observations.list,list);
      runs.push(context.authorizationScope.botRef);
      return execute(input);
    };
  }};
  Object.assign(game.bots[0],{entityActions,openEntityObservation:()=>({list,resolveVisible,dispose(){}}),
    itemActions:{currentWindowGeneration:()=>generation},inventoryActions:{currentWindowRef:()=>opened}});
  const signal=new AbortController().signal;
  /** @param {string} name @param {object} input @param {string} [requestKey] */
  const call=async(name,input,requestKey='read-'+(++serial))=>
    /** @type {any} */(await game.application.call(name,input,{requestKey,signal}));
  /** @param {string} operationRef @param {object} [fields] */
  const status=async(operationRef,fields={})=>(await call('inspect_operations',{intent:'status',operationRef,...fields})).data.operation;
  return {clock,call,status,prepared,runs,replace:()=>{generation++;},window:(/** @type {string|null} */ ref)=>{opened=ref;}};
}

test('三种实体动作按角色调用，入队前锁定目标、物品、手和来源，幂等重放不再准备或执行',async t=>{
  const f=fixture(t),[a,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  await assert.rejects(f.call(tool,{intent:'care',roleRef:b.roleRef},'unavailable'),{code:'actionUnavailable'});
  for(const intent of kinds){
    const key='entity-'+intent,fields={...args(intent),roleRef:a.roleRef,entityRef:'one',hand:'off',from:9,fixedPosition:true};
    const first=await f.call(tool,fields,key);assert.equal(first.kind,'accepted');
    const replay=intent==='display'?{...fields,item:items.display}:fields;
    assert.deepEqual(await f.call(tool,replay,key),first);
    await turn();
    const ref=first.operation.ref,op=await f.status(ref);
    assert.deepEqual([op.state,op.outcome,op.data.entityRef,op.data.item,op.data.hand,op.data.handStatus],
      ['completed','achieved','one',items[intent],'off','restored']);
    assert.deepEqual([op.data.changed,op.data.confirmedCount,op.data.consumedCount,op.data.durabilityUsed],
      [true,1,intent==='care'?0:1,intent==='care'?1:0]);
    await assert.rejects(f.status(ref,{roleRef:b.roleRef}),{code:'operationNotFound'});
    for(const difference of [{entityRef:'two'},{hand:'main'},{from:10},...(intent==='display'?[{item:'dirt'}]:[])])
      await assert.rejects(f.call(tool,{...fields,...difference},key),{code:'requestConflict'});
    assert.deepEqual(await f.call(tool,fields,key),first);
  }
  assert.deepEqual(f.runs,['A','A','A']);
  assert.deepEqual(f.prepared,kinds.map(intent=>({intent,entityRef:'one',nearest:undefined,radius:8,fixedPosition:true,
    item:items[intent],hand:'off',from:9,currentHand:undefined})));
  assert.ok(f.prepared.every(value=>Object.isFrozen(value)));
});

test('实际排队期间切换窗口、窗口同号换代和已开窗均不得发送，恢复后新请求可以执行',async t=>{
  const f=fixture(t);
  for(const intent of kinds){
    if(intent==='display')f.window('open');
    await f.call('wait_for',{intent:'duration',durationMs:20});await turn();
    const input={...args(intent),nearest:species[intent],radius:4,currentHand:true};
    const {operation}=await f.call(tool,input,'queued-'+intent);
    assert.equal((await f.status(operation.ref)).state,'queued');
    if(intent==='care')f.replace();
    if(intent==='equipment')f.window('other');
    f.clock.advanceTo(f.clock.nowMonoMs()+20);await turn();
    const op=await f.status(operation.ref);
    assert.deepEqual([op.outcome,op.data.reason,op.data.sentToServer,op.data.confirmedCount,op.data.consumedCount],
      ['unmet','windowChanged',false,0,0]);
    f.window(null);
  }
  assert.equal(f.runs.length,0);
  const {operation}=await f.call(tool,{intent:'care',nearest:'sheep',radius:4,currentHand:true},'ready');
  await turn();assert.equal((await f.status(operation.ref)).outcome,'achieved');
  assert.deepEqual(f.runs,['A']);
  assert.deepEqual(f.prepared.at(-1),{intent:'care',entityRef:undefined,nearest:'sheep',radius:4,
    fixedPosition:false,item:items.care,hand:undefined,from:undefined,currentHand:true});
});

test('单意图回执区分剪刀损耗、鞍和展示物消耗，最后耐久允许剪刀耗尽',()=>{
  for(const intent of kinds){
    const data=success({intent,entityRef:'one',radius:8,fixedPosition:false,item:items[intent]});
    const result={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved',data};
    assert.doesNotThrow(()=>validatePlayerResult(tool,result,intent));
    for(const other of kinds)if(other!==intent)assert.throws(()=>validatePlayerResult(tool,result,other));
    if(intent==='care')assert.doesNotThrow(()=>validatePlayerResult(tool,{...result,data:{...data,consumedCount:1}},intent));
    for(const change of [{changed:false},{sentToServer:false},{confirmedCount:0},{entityRef:null},
      {handStatus:'changed'},{consumedCount:2},{durabilityUsed:intent==='care'?0:1},{entityId:17}])
      assert.throws(()=>validatePlayerResult(tool,{...result,data:{...data,...change}},intent));
  }
});

test('两侧变化均已观察但交互确认未完成时保留未知，已发送的请求不返回未操作原因',()=>{
  const request=/** @type {const} */({intent:'display',item:items.display,radius:8,fixedPosition:false});
  const state=success(request);
  const uncertain=entityResult({...state,confirmedCount:0},'unconfirmed');
  assert.equal(uncertain.outcome,'unknown');
  assert.ok(matchesEntity(/** @type {Data} */(uncertain.data),uncertain.outcome,request));
  const filled=entityResult(state,'filled');
  assert.equal(matchesEntity(/** @type {Data} */(filled.data),filled.outcome,request),false);
});

test('目标无须再操作、目标变化但手部回执未到、已生效却归还失败分别呈现',async t=>{
  const f=fixture(t,input=>{
    if(input.intent==='equipment')return entityResult(initialEntity(input),'saddled');
    if(input.intent==='display')return entityResult({...success(input),confirmedCount:0,consumedCount:null,durabilityUsed:null},'unconfirmed');
    return entityResult({...success(input),handStatus:'changed'},'restoreFailed');
  });
  for(const intent of kinds){
    const {operation}=await f.call(tool,{...args(intent),entityRef:'one',hand:'main',from:9},'result-'+intent);
    await turn();
    const {data,outcome}=await f.status(operation.ref);
    assert.deepEqual([outcome,data.reason,data.sentToServer,data.changed,data.confirmedCount,data.consumedCount,data.durabilityUsed],
      intent==='care'?['partial','restoreFailed',true,true,1,0,1]:
      intent==='display'?['unknown','unconfirmed',true,true,0,null,null]:['unmet','saddled',false,false,0,0,0]);
  }
});

test('已经剪过毛、已有鞍和展示框已占用的原因不能跨物品套用',async t=>{
  const reasons={care:'sheared',equipment:'saddled',display:'filled'};
  let reason='';
  const f=fixture(t,input=>entityResult(initialEntity(input),reason));
  for(const intent of kinds)for(const source of kinds){
    reason=reasons[source];
    const {operation}=await f.call(tool,{...args(intent),entityRef:'one'},intent+'-'+source);
    await turn();
    if(intent!==source){
      await assert.rejects(f.status(operation.ref),{code:'invalidResult'});
      continue;
    }
    const op=await f.status(operation.ref);
    assert.deepEqual([op.outcome,op.data.reason,op.data.sentToServer,op.data.item],['unmet',reason,false,items[intent]]);
  }
});

test('回读对齐原目标、物品、手、来源和固定站位，拒绝串用或伪造完成',async t=>{
  /** @type {object} */let patch={};
  const f=fixture(t,input=>createActionResult('achieved',{...success(input),...patch}));
  /** @type {[typeof kinds[number],object,object][]} */
  const cases=[
    ['care',{entityRef:'sheep'},{entityRef:'other'}],
    ['equipment',{hand:'main'},{hand:'off'}],
    ['equipment',{from:9,hand:'off'},{handStatus:'unchanged'}],
    ['care',{from:45,hand:'off'},{handStatus:'restored'}],
    ['display',{from:45,hand:'main'},{handStatus:'unchanged'}],
    ['care',{currentHand:true},{handStatus:'restored'}],
    ['display',{fixedPosition:true},{approach:{arrived:true,position:{x:4,y:64,z:2},sentToServer:true,message:null}}],
    ['display',{item:'torch'},{item:'minecraft:apple'}],
    ['equipment',{},{item:'minecraft:bread'}],
    ['care',{},{durabilityUsed:null,consumedCount:null}],
    ['display',{},{consumedCount:0}],
    ['equipment',{},{changed:null}],
    ['care',{},{internalSource:'private'}]
  ];
  for(const [i,[intent,input,change]] of cases.entries()){
    patch=change;
    const {operation}=await f.call(tool,{...args(intent),...input},'bad-'+i);
    await turn();
    await assert.rejects(f.status(operation.ref),{code:'invalidResult'},'回执 '+i);
  }
  patch={};
  const {operation}=await f.call(tool,{intent:'display',entityRef:'one',item:'torch',from:45,hand:'main'},'correct');
  await turn();
  const op=await f.status(operation.ref);
  assert.deepEqual([op.outcome,op.data.item,op.data.handStatus],['achieved','minecraft:torch','restored']);
});
