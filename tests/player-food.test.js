import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { foodProgress,foodRequest,foodResult,matchesFood } from '../src/contracts/food-supply.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/food-supply.js').FoodData} Data */
/** @typedef {import('../src/contracts/food-supply.js').FoodRequest} Request */
const tool='collect_resources',base={intent:'food',item:'bread'};
const callOptions=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});

test('食物获取按允许来源、处置意图、数量和工作台参数区分请求，目录与实际入口相同',()=>{
  const schema=getPlayerToolSpecs().find(row=>row.name===tool)?.inputSchema;
  assert.ok(schema);
  const check=new Ajv2020({strict:true}).compile(schema);
  for(const fields of [{},{count:2,likeSlot:45},{targetCount:1,sources:['inventory']},
    {targetFood:20,hand:'off',sources:['inventory','drops'],radius:16},
    {targetCount:2,sources:['inventory','craft'],maxBatches:1,x:0,y:-4,z:0,fixedPosition:true},
    {sources:['craft','inventory','drops'],item:'minecraft:bread',entityRef:'old',count:2147483647},
    {sources:['drops'],item:'apple',strictQuantity:true}]){
    const input={...base,...fields};
    assert.ok(check(input),JSON.stringify(check.errors));
    assert.deepEqual(validatePlayerParameters(input,tool),input);
  }
  for(const fields of [{item:null},{item:''},{sources:[]},{sources:['craft','craft']},{sources:['craft','bag']},
    {targetFood:0},{targetFood:21},{hand:'main'},{count:1,targetFood:10},{count:2,targetCount:2},{targetFood:9,targetCount:4},
    {maxBatches:1},{x:1,y:2,z:3},{sources:['craft'],x:1},{sources:['craft'],maxBatches:33},
    {sources:['craft'],item:'apple'},{sources:['inventory']},{sources:['inventory'],targetFood:20,entityRef:'a'},
    {sources:['craft'],radius:5},{unit:'items'},{likeSlot:8},{from:9},{timeoutMs:-1}]){
    const input={...base,...fields};
    assert.equal(check(input),false,JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,tool),{code:'invalidParameters'});
  }
  const request=foodRequest(base);
  assert.equal(request.item,'minecraft:bread');assert.equal(request.unit,'food');
  assert.equal(request.count,1);assert.deepEqual(request.sources,['inventory','drops']);
});

test('加工、净增、储备和消耗的回执不能替代进食成功或越过原始来源和数量限制',()=>{
  const request=foodRequest({...base,sources:['craft'],targetFood:15,maxBatches:1});
  const progress={...foodProgress(),confirmedCount:1,craftedCount:1,storedCount:1,finalCount:0,
    consumedCount:1,foodBefore:10,foodAfter:15,sentToServer:true};
  const action=foodResult(request,null,progress);
  const data=/** @type {Data} */(action.data);
  assert.ok(matchesFood(data,'achieved',request));
  const reply={kind:'result',operation:{ref:'meal',state:'completed'},...action};
  validatePlayerResult(tool,reply);validatePlayerResult(tool,reply,'food');
  for(const intent of ['gather','items','experience'])assert.throws(()=>validatePlayerResult(tool,reply,intent));
  for(const change of [{item:'minecraft:apple'},{unit:'reserve'},{confirmedCount:0},{consumedCount:null},{foodAfter:12},
    {foodBefore:null},{storedCount:2},{sentToServer:false},{craftedCount:2},{remainingCount:3},{levelBefore:1},{repairedCount:0}]){
    assert.throws(()=>validatePlayerResult(tool,{...reply,data:{...data,...change}},'food'),JSON.stringify(change));
  }
  assert.equal(matchesFood(data,'achieved',{...request,sources:['inventory']}),false);
  assert.equal(matchesFood(data,'achieved',{...request,item:'minecraft:apple'}),false);
  assert.equal(matchesFood(data,'achieved',{...request,count:12}),false);
  assert.equal(matchesFood({...data,storedCount:2,craftedCount:2,finalCount:1},'achieved',request),false);
  const more=foodRequest({...base,targetCount:3});
  const stock=foodResult(more,null,{...foodProgress(),storedCount:2,finalCount:4});
  const stored=/** @type {Data} */(stock.data);
  assert.equal(stored.extraCount,1);assert.equal(stored.remainingCount,0);assert.ok(matchesFood(stored,'achieved',more));
  const prior=foodResult(more,null,{...foodProgress(),finalCount:6});
  assert.equal(/** @type {Data} */(prior.data).extraCount,0);
  const pending=foodResult(request,'unknown',{...progress,consumedCount:null,foodAfter:null,finalCount:null,confirmedCount:0},true);
  const unresolved=/** @type {Data} */(pending.data);
  assert.equal(unresolved.storedCount,1);assert.equal(unresolved.consumedCount,null);assert.equal(unresolved.remainingCount,null);
  assert.equal(unresolved.extraCount,null);assert.ok(matchesFood(unresolved,'unknown',request));
});

test('队列内的食物操作只用原角色与窗口，重复请求不重复加工，越过制作上限的结果不能投影',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const bot=f.bots[0],call=f.application.call;
  let generation=1,prepared=0,runs=0;
  Object.assign(bot,{openEntityObservation:()=>({list:()=>assert.fail(),read:()=>assert.fail(),resolveVisible:()=>null,dispose(){}}),
    itemActions:{currentWindowGeneration:()=>generation},pickupControl:{prepareFood(/** @type {Request} */ input){
      assert.equal(input.unit,'reserve');assert.equal(input.item,'minecraft:bread');
      assert.deepEqual(input.sources,['craft']);assert.equal(input.maxBatches,1);
      prepared++;
      return async()=>{
        const n=++runs;
        return foodResult(input,null,{...foodProgress(),craftedCount:n,storedCount:n,finalCount:n,sentToServer:true});
      };
    }}});
  const args={...base,targetCount:1,sources:['craft'],maxBatches:1};
  const start=async (/** @type {string} */ id)=>/** @type {any} */(await call(tool,args,callOptions(id)));
  const status=async (/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},callOptions('read-'+ref))).data.operation;
  await call('wait_for',{intent:'duration',durationMs:100},callOptions('wait'));
  const held=await start('held');generation++;await turn();clock.advanceTo(100);await turn();
  const stopped=await status(held.operation.ref);assert.equal(stopped.outcome,'unmet');assert.equal(runs,0);
  const ok=await start('meal');await turn();
  assert.equal((await status(ok.operation.ref)).data.storedCount,1);
  assert.deepEqual(await start('meal'),ok);assert.equal(runs,1);assert.equal(prepared,2);
  await assert.rejects(call(tool,{...args,maxBatches:2},callOptions('meal')),{code:'requestConflict'});
  const wrong=await start('over');await turn();
  await assert.rejects(status(wrong.operation.ref),{code:'invalidResult'});
});
