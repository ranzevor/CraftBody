import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { gatherRequest,gatherResult,matchesGather } from '../src/contracts/gather.js';
import { matchesPickup, noPickup, pickupResult } from '../src/contracts/pickup.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/pickup.js').PickupRequest} Input */
/** @typedef {import('../src/contracts/pickup.js').PickupData} Data */
const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
const tool='collect_resources';
const facts={...noPickup,confirmedCount:1,storedCount:4};

test('批量采集绑定允许方块、完整区域、工具和物品样本，净增目标与最终库存互斥',()=>{
  const schema=getPlayerToolSpecs().find(t=>t.name===tool)?.inputSchema;assert.ok(schema);
  const check=new Ajv2020({strict:true}).compile(schema);
  const base={intent:'gather',blocks:['dirt','grass_block'],item:'dirt'};
  for(const args of [base,{...base,likeSlot:45,maxBlocks:1,x:0,y:64,z:-1,targetCount:2,toolSlot:9,tool:'iron_shovel'},
    {...base,count:8,radius:4,maxBlocks:32,fixedPosition:true,strictQuantity:false,timeoutMs:3500}]){
    assert.ok(check(args));assert.deepEqual(validatePlayerParameters(args,tool),args);
  }
  for(const bad of [{x:1},{y:0,z:2},{blocks:[]},{blocks:['dirt','dirt']},{blocks:['Air']},{likeSlot:8},
    {toolSlot:46},{tool:''},{maxBlocks:33},{maxBlocks:0},{count:1,targetCount:1},{targetCount:0},
    {radius:5},{unit:'items'},{entityRef:'outside'},{intent:'items'},{roleRef:''}]){
    const args={...base,...bad};
    assert.equal(check(args),false,JSON.stringify(args));
    assert.throws(()=>validatePlayerParameters(args,tool),{code:'invalidParameters'});
  }
  assert.throws(()=>validatePlayerParameters({...base,blocks:['dirt','minecraft:dirt']},tool),{code:'invalidParameters'});
  const request=gatherRequest(base);
  assert.equal(request.radius,4);assert.equal(request.count,1);assert.equal(request.unit,'gain');
  assert.deepEqual(request.blocks,['minecraft:dirt','minecraft:grass_block']);
  assert.equal(gatherRequest({...base,x:1,y:2,z:3}).radius,0);
});

test('采集的移除数、入包数、最终数量和缺口分别校验，不能用单格臆造两件',()=>{
  const batch=gatherRequest({item:'dirt',blocks:['dirt'],count:2,maxBlocks:2});
  const actual={confirmedCount:2,storedCount:2,finalCount:3,sentToServer:true};
  const result=gatherResult(batch,null,actual),data=/** @type {import('../src/contracts/gather.js').GatherData} */(result.data);
  const response={kind:'result',operation:{ref:'gather',state:'completed'},...result};
  validatePlayerResult(tool,response,'gather');validatePlayerResult(tool,response);
  assert.throws(()=>validatePlayerResult(tool,response,'items'));
  assert.equal(matchesGather(data,'achieved',batch),true);
  assert.equal(matchesGather(data,'achieved',{...batch,maxBlocks:1}),false);
  for(const change of [{confirmedCount:1},{confirmedCount:0},{storedCount:1},{storedCount:null},{finalCount:1},
    {remainingCount:1},{unit:'points'},{xpAfter:1},{sentToServer:false},{extraCount:1}]){
    assert.throws(()=>validatePlayerResult(tool,{...response,data:{...data,...change}},'gather'));
  }
  const existing=gatherResult({...batch,unit:'stock'},null,{...actual,confirmedCount:0,storedCount:0,sentToServer:false});
  assert.equal(existing.outcome,'achieved');
  const met=/** @type {import('../src/contracts/gather.js').GatherData} */(existing.data);
  assert.equal(met.remainingCount,0);assert.equal(met.extraCount,0);assert.ok(matchesGather(met,'achieved'));
  const blocked=gatherResult(batch,'limit',{...actual,confirmedCount:1,storedCount:1});
  assert.equal(blocked.outcome,'partial');assert.equal(/** @type {Data} */(blocked.data).remainingCount,1);
  const unknown=gatherResult(batch,'unconfirmed',{...actual,storedCount:null,finalCount:null},true);
  assert.equal(unknown.outcome,'unknown');assert.equal(/** @type {Data} */(unknown.data).remainingCount,null);
  const cleanup=settleActionResult(result,{status:'isolated',releasedResources:[],confirmedChanges:null,unknownEffects:null,issues:[]});
  assert.equal(cleanup.outcome,'unknown');assert.equal(/** @type {Data} */(cleanup.data).storedCount,2);
});

test('采集在接纳时绑定窗口、角色和原始上限，重复键不再准备，回执不能放大本批授权',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const bot=f.bots[0],call=f.application.call;
  let generation=1,runs=0,preparations=0;
  Object.assign(bot,{openEntityObservation:()=>({list:()=>assert.fail(),read:()=>assert.fail(),resolveVisible:()=>null,dispose(){}}),
    itemActions:{currentWindowGeneration:()=>generation},pickupControl:{prepareGather(/** @type {import('../src/contracts/gather.js').GatherRequest} */ input){
      preparations++;assert.equal(input.item,'minecraft:dirt');assert.equal(input.maxBlocks,1);
      return async()=>{
        const n=++runs;
        return gatherResult(input,null,{confirmedCount:n,storedCount:n,finalCount:n,sentToServer:true});
      };
    }}});
  const args={intent:'gather',item:'dirt',blocks:['dirt'],maxBlocks:1};
  const run=async (/** @type {string} */ key)=>/** @type {any} */(await call(tool,args,request(key)));
  const read=async(/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},request('read-'+ref))).data.operation;
  await call('wait_for',{intent:'duration',durationMs:100},request('hold'));
  const first=await run('wait');generation++;await turn();clock.advanceTo(100);await turn();
  assert.equal((await read(first.operation.ref)).outcome,'unmet');assert.equal(runs,0);
  const ok=await run('valid');await turn();
  assert.equal((await read(ok.operation.ref)).outcome,'achieved');assert.deepEqual(await run('valid'),ok);
  assert.equal(preparations,2);assert.equal(runs,1);
  await assert.rejects(call(tool,{...args,maxBlocks:2},request('valid')),{code:'requestConflict'});
  const forged=await run('forged');await turn();
  await assert.rejects(read(forged.operation.ref),{code:'invalidResult'});
});

test('收集请求区分件、堆、吸收次数、经验点和等级，拒绝跨意图参数',()=>{
  const schema=getPlayerToolSpecs().find(t=>t.name===tool)?.inputSchema;
  assert.ok(schema);
  const check=new Ajv2020({strict:true}).compile(schema);
  for(const args of [{intent:'items'},{intent:'experience'},
    {intent:'items',count:2147483647,item:'minecraft:dirt',likeSlot:45,unit:'items',strictQuantity:true},
    {intent:'items',count:1,unit:'stacks',likeSlot:9,roleRef:'Alice',radius:16},
    ...['orbs','points','levels'].map(unit=>({intent:'experience',entityRef:'x',fixedPosition:true,radius:1,unit,timeoutMs:1000}))]){
    assert.ok(check(args),JSON.stringify(args));
    assert.deepEqual(validatePlayerParameters(args,tool),args);
  }
  for(const args of [{intent:'items',unit:'points'},{intent:'items',item:''},{intent:'items',item:'Dirt'},
    {intent:'items',likeSlot:8},{intent:'items',likeSlot:46},{intent:'items',count:0},{intent:'items',count:1.2},
    {intent:'items',count:2147483648},{intent:'experience',unit:'items'},{intent:'experience',likeSlot:36},
    {intent:'experience',item:'bread'},{intent:'experience',radius:0},{intent:'experience',radius:17},
    {intent:'experience',entityRef:''},{intent:'experience',fixedPosition:1},{intent:'items',strictQuantity:'true'}]){
    assert.equal(check(args),false,JSON.stringify(args));
    assert.throws(()=>validatePlayerParameters(args,tool),{code:'invalidParameters'});
  }
});

test('同一堆按件有超量，按堆恰好。修补和点数未知时仍可确认吸收，不能用未知代替实得',()=>{
  /** @type {Input} */const input={unit:'items',count:3,radius:8};
  const action=pickupResult(input,null,facts,true);
  const data=/** @type {Data} */(action.data);
  const reply={kind:'result',operation:{ref:'take',state:'completed'},...action};
  assert.equal(data.extraCount,1);assert.ok(matchesPickup(data,action.outcome,input));
  validatePlayerResult(tool,reply,'items');validatePlayerResult(tool,reply);
  assert.throws(()=>validatePlayerResult(tool,reply,'experience'));
  for(const change of [{confirmedCount:0},{extraCount:0},{storedCount:null},{storedCount:1},{unit:'orbs'},
    {levelBefore:0,levelAfter:1},{repairedCount:0},{requestedCount:0},{xpAfter:1},{unknown:1}]){
    assert.throws(()=>validatePlayerResult(tool,{...reply,data:{...data,...change}},'items'));
  }
  assert.equal(matchesPickup(data,'achieved',{...input,fixedPosition:true}),false);
  const stack=pickupResult({...input,count:1,unit:'stacks'},null,facts);
  assert.equal(/** @type {Data} */(stack.data).extraCount,0);
  const orphan=pickupResult({...input,count:1,unit:'orbs'},null,{...facts,storedCount:null});
  validatePlayerResult(tool,{...reply,...orphan},'experience');
  const orb=/** @type {Data} */(orphan.data);
  assert.ok(matchesPickup(orb,'achieved'));assert.equal(matchesPickup({...orb,unit:'points'},'achieved'),false);
  const interrupted=settleActionResult(action,{status:'isolated',releasedResources:[],confirmedChanges:null,unknownEffects:null,issues:[]});
  assert.equal(interrupted.outcome,'unknown');assert.equal(/** @type {Data} */(interrupted.data).storedCount,4);
});

test('排队窗口、角色和重放只认原收集，回执必须绑定最初计量方式与数量',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const bot=f.bots[0],call=f.application.call;
  let generation=1,prepared=0,runs=0;
  const resolveVisible=()=>null;
  Object.assign(bot,{openEntityObservation:()=>({list:()=>assert.fail(),read:()=>assert.fail(),resolveVisible,dispose(){}}),
    itemActions:{currentWindowGeneration:()=>generation},pickupControl:{prepare(/** @type {Input} */ input){
      prepared++;
      return async (/** @type {any} */ context,/** @type {import('../src/contracts/pickup.js').PickupObservations} */ observations)=>{
        assert.equal(observations.resolve,resolveVisible);assert.equal(input.item,'minecraft:dirt');
        assert.equal(input.unit,'items');assert.equal(input.radius,8);assert.equal(input.count,3);
        runs++;return pickupResult(runs===1?input:{...input,count:4},null,facts,true);
      };
    }}});
  const status=async (/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},request('look-'+ref))).data.operation;
  const args={intent:'items',item:'dirt',count:3};
  const run=async (/** @type {string} */ key)=>/** @type {any} */(await call(tool,args,request(key)));
  const wait=await call('wait_for',{intent:'duration',durationMs:100},request('wait'));
  assert.equal(wait.kind,'accepted');
  const queued=await run('queued');generation++;await turn();clock.advanceTo(100);await turn();
  const refused=await status(queued.operation.ref);assert.equal(refused.outcome,'unmet');assert.equal(runs,0);
  const original=await run('once');await turn();
  assert.equal((await status(original.operation.ref)).data.storedCount,4);
  assert.deepEqual(await run('once'),original);assert.equal(prepared,2);assert.equal(runs,1);
  await assert.rejects(call(tool,{...args,count:4},request('once')),{code:'requestConflict'});
  const other=await run('other');await turn();
  await assert.rejects(status(other.operation.ref),{code:'invalidResult'});
});
