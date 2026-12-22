import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { matchesMount, mountResult } from '../src/contracts/mount.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/mount.js').MountData} Data */
/** @typedef {import('../src/contracts/mount.js').MountRequest} Input */
const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
const approach={arrived:true,position:{x:7,y:17,z:6},sentToServer:true,message:null};

test('精确引用与自动选择互斥，按种类和半径筛选仅用于寻找已有载具',()=>{
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(tool=>tool.name==='interact_entity');assert.ok(spec);
    const check=new Ajv2020({strict:true}).compile(spec.inputSchema);
    for(const fields of [{},{fixedPosition:true},{radius:16},{nearest:'boat',radius:1},{nearest:'chest_boat',radius:4},{nearest:'minecart'},{nearest:'horse',fixedPosition:true},{nearest:'donkey',radius:9},{nearest:'mule'},
      {nearest:'skeleton_horse'},{nearest:'zombie_horse',fixedPosition:true},{nearest:'camel'},
      {entityRef:'车'.repeat(64),roleRef:'player',timeoutMs:120000}]){
      const args={intent:'mount',...fields};
      assert.ok(check(args));assert.deepEqual(validatePlayerParameters(args,'interact_entity'),args);
    }
    for(const fields of [{entityRef:'a',nearest:'boat'},{entityRef:'a',radius:3},{entityRef:'车'.repeat(65)},{entityRef:''},
      {radius:17},{radius:1.2},{radius:0},{nearest:'chest_boat',entityRef:'a'},{nearest:'chest_minecart'},{nearest:'skeleton'},{nearest:'skeleton_horses'},
      {nearest:'skeleton_horse',entityRef:'skeleton1'},{nearest:'zombie_horse',entityRef:'zombie1'},{nearest:'donkey',entityRef:'donkey1'},{nearest:'horse',entityRef:'horse1'},{timeoutMs:1},{fixedPosition:1},
      {entityId:7},{deploy:true},{x:5},{hand:'both'}]){
      const args={intent:'mount',...fields};
      assert.equal(check(args),false);
      assert.throws(()=>validatePlayerParameters(args,'interact_entity'),{code:'invalidParameters'});
    }
  }
});

test('成功须有目标、写入及正式乘坐事实，未决收尾仍保留乘坐与接近',()=>{
  const action=mountResult('car',null,approach,true);
  const data=/** @type {Data} */(action.data);
  const reply={kind:'result',operation:{ref:'ref',state:'completed'},...action};
  assert.ok(matchesMount(data,'achieved',{entityRef:'car'}));
  assert.equal(matchesMount(data,'achieved',{entityRef:'other'}),false);
  assert.equal(matchesMount(data,'achieved',{fixedPosition:true}),false);
  for(const intent of ['mount',undefined]){
    validatePlayerResult('interact_entity',reply,intent);
    for(const change of [{sentToServer:false},{mounted:null},{entityRef:null},{message:'已执行'},{approach:{...approach,arrived:false}}]){
      assert.throws(()=>validatePlayerResult('interact_entity',{...reply,data:{...data,...change}},intent));
    }
  }
  const failed=settleActionResult(action,{status:'isolated',confirmedChanges:null,unknownEffects:null,releasedResources:[],issues:[]});
  assert.equal(failed.outcome,'unknown');
  const facts=/** @type {Data} */(failed.data);
  assert.equal(facts.mounted,true);assert.deepEqual(facts.approach,approach);
  assert.ok(matchesMount(facts,'unknown'));
  const operation={ref:'op',state:'failed',...failed,error:{code:'EFFECT_UNCONFIRMED',message:'请查询',retry:'inspect_first'}};
  validatePlayerResult('inspect_operations',{kind:'result',outcome:'achieved',data:{operation,acknowledged:false}});
  validatePlayerResult('control_operations',{kind:'result',outcome:'not_applicable',data:{targetOperation:operation,changed:false}});
});

test('排队换窗不触发乘坐，重复请求只保留原回执，执行端不能换用另一实体',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const bot=f.bots[0],call=f.application.call;
  let generation=1,calls=0;
  const resolveVisible=()=>({entityRef:'car',id:2,incarnation:6,species:'minecraft:minecart'});
  Object.assign(bot,{openEntityObservation:()=>({list:()=>assert.fail(),resolveVisible,dispose(){}}),
    itemActions:{currentWindowGeneration:()=>generation},
    mountControl:{async mount(/** @type {Input} */ input,/** @type {any} */ context,
      /** @type {import('../src/contracts/mount.js').MountObservations} */ observations){
      calls++;assert.equal(input.entityRef,'car');assert.equal(observations.resolve,resolveVisible);
      return mountResult(calls===1?'car':'other',null,null,true);
    }}});
  const status=async (/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},request('look-'+ref))).data.operation;
  const run=async (/** @type {string} */ key)=>/** @type {any} */(await call('interact_entity',
    {intent:'mount',entityRef:'car'},request(key)));
  const wait=await call('wait_for',{intent:'duration',durationMs:100},request('wait'));assert.equal(wait.kind,'accepted');
  const queued=await run('queue');assert.equal(queued.kind,'accepted');generation++;
  await turn();clock.advanceTo(100);await turn();
  const refused=await status(queued.operation.ref);assert.equal(refused.outcome,'unmet');assert.equal(refused.data.sentToServer,false);
  assert.equal(calls,0);
  const first=await run('once');await turn();
  assert.equal((await status(first.operation.ref)).data.mounted,true);
  assert.deepEqual(await run('once'),first);assert.equal(calls,1);
  const wrong=await run('other');await turn();
  await assert.rejects(status(wrong.operation.ref),{code:'invalidResult'});
});
