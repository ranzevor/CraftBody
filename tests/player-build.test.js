import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { buildResult,matchesBuild,structureRequest } from '../src/contracts/build.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { getPlayerToolSpecs,validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/build.js').BuildRequest} Request */
/** @typedef {import('../src/contracts/build.js').BuildData} Data */
const base={x:8,y:17,z:10};
const first={dx:0,dy:0,dz:0,block:'oak_planks'},second={dx:0,dy:1,dz:0,block:'stone'};
const simple={...base,intent:'blueprint',blocks:[second,first]};
const house={...base,intent:'shelter',width:3,length:4,item:'stone'};
const fence={...house,intent:'fence',item:'minecraft:oak_fence'};
const options=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});

test('施工目录只接受声明式目标、保护范围、站位和预算，拒绝动作列表、越界和重复位置',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='build');assert.ok(spec);
  const valid=new Ajv2020({strict:true}).compile(spec.inputSchema);
  for(const input of [simple,house,fence,{...simple,blocks:[{...first,block:'crafting_table'}]},{...house,width:6,length:6,entrance:'east',height:5,maxBlocks:128},
    {...simple,maxBlocks:1,protect:[base],fixedPosition:true},
    {...simple,blocks:[{...first,dx:-15,dy:15,block:'minecraft:stone_slab[type=bottom,waterlogged=false]'}]}]){
    assert.ok(valid(input),JSON.stringify(valid.errors));
    assert.deepEqual(validatePlayerParameters(input,'build'),input);
  }
  for(const input of [{...simple,blocks:[]},{...simple,blocks:[first,first]},{...simple,blocks:[{...first,dx:16}]},
    {...simple,blocks:[{...first,dy:0.5}]},{...simple,blocks:[{...first,action:'dig'}]},
    {...simple,blocks:[{...first,block:'stone[axis=x,axis=y]'}]},{...simple,protect:[{...base,replace:true}]},
    {...simple,protect:[]},{...simple,maxBlocks:0},{...simple,maxBlocks:129},{...simple,steps:[]},
    {...house,width:2},{...house,length:7},{...house,height:2},{...house,entrance:'up'},{...fence,height:2}]){
    assert.equal(valid(input),false,JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,'build'),{code:'invalidParameters'});
  }
  for(const input of [{...simple,blocks:[first,{...first,block:'dirt'}]}, {...simple,y:2047},
    {...simple,blocks:[{...first,block:'stone_slab[type=top]'}]},{...simple,blocks:[{...first,block:'sand'}]},
    {...simple,blocks:[{...first,block:'stone[axis=x]'}]},{...simple,blocks:[{...first,block:'command_block'}]},
    {...house,x:29999999},{...house,y:-2048},{...house,item:'stone_slab'},{...house,item:'crafting_table'},{...fence,item:'stone'}])
    assert.throws(()=>validatePlayerParameters(input,'build'),{code:'invalidParameters'});
});

test('目标符合格数与实际放置和消费独立，不能将既有墙体记作本次消费',()=>{
  const input=structureRequest({...simple,maxBlocks:1});assert.ok(input);
  const actual=buildResult(input,null,{confirmedCount:2,placedCount:1,consumedCount:1,sentToServer:true,next:null});
  const data=/** @type {Data} */(actual.data);
  assert.ok(matchesBuild(data,'achieved',input));
  const reply={kind:'result',operation:{ref:'build',state:'completed'},...actual};
  validatePlayerResult('build',reply);validatePlayerResult('build',reply,'blueprint');
  assert.equal(matchesBuild({...data,placedCount:2,consumedCount:2},'achieved',input),false);
  const complete=buildResult(input,null,{confirmedCount:2,placedCount:0,consumedCount:0,sentToServer:false,next:null});
  assert.ok(matchesBuild(/** @type {Data} */(complete.data),'achieved',input));
  for(const extra of [{consumedCount:0},{sentToServer:false},{confirmedCount:1},{placedCount:3},{consumedCount:null},
    {remainingCount:2},{item:'minecraft:dirt'},{position:base},{message:'未知来源'},{extra:true}])
    assert.throws(()=>validatePlayerResult('build',{...reply,data:{...data,...extra}},'blueprint'));
  const result=buildResult(input,'budget',{confirmedCount:1,placedCount:1,consumedCount:1,sentToServer:true,next:input.cells[1]});
  const partial=/** @type {Data} */(result.data);
  assert.equal(result.outcome,'partial');assert.ok(matchesBuild(partial,'partial',input));
  assert.equal(matchesBuild({...partial,item:'minecraft:dirt'},'partial',input),false);
  assert.equal(matchesBuild({...partial,position:base},'partial',input),false);
  const pending=buildResult(input,'unknown',{confirmedCount:0,placedCount:0,consumedCount:null,
    sentToServer:true,next:input.cells[0],unknown:true});
  assert.ok(matchesBuild(/** @type {Data} */(pending.data),'unknown',input));
  const final=settleActionResult(actual,{status:'timeout',releasedResources:[],confirmedChanges:null,unknownEffects:null,issues:[]});
  assert.equal(final.outcome,'unknown');assert.equal(/** @type {Data} */(final.data).placedCount,1);
  assert.equal(/** @type {Data} */(final.data).consumedCount,1);
});

test('施工受理绑定角色和窗口，重复键不重新排队，结果不能超过原放置上限',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const bot=f.bots[0],call=f.application.call;
  let version=1,prepared=0,runs=0;
  Object.assign(bot,{itemActions:{currentWindowGeneration:()=>version},buildControl:{prepare(/** @type {Request} */ request){
    prepared++;assert.ok(Object.isFrozen(request));assert.ok(Object.isFrozen(request.cells));
    return async()=>{
      runs++;
      const n=request.cells.length;
      return buildResult(request,null,{confirmedCount:n,placedCount:n,consumedCount:n,sentToServer:true,next:null});
    };
  }}});
  const start=async(/** @type {object} */ args,/** @type {string} */ key)=>/** @type {any} */(await call('build',args,options(key)));
  const read=async(/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},options('status-'+ref))).data.operation;
  await call('wait_for',{intent:'duration',durationMs:100},options('wait'));
  const held=await start(simple,'held');version++;await turn();clock.advanceTo(100);await turn();
  assert.equal((await read(held.operation.ref)).outcome,'unmet');assert.equal(runs,0);
  for(const row of [simple,fence,house]){
    const accepted=await start(row,row.intent);await turn();assert.equal((await read(accepted.operation.ref)).outcome,'achieved');
    assert.deepEqual(await start(row,row.intent),accepted);
    await assert.rejects(start({...row,maxBlocks:1},row.intent),{code:'requestConflict'});
  }
  assert.equal(runs,3);assert.equal(prepared,4);
  const over=await start({...simple,maxBlocks:1},'over');await turn();
  await assert.rejects(read(over.operation.ref),{code:'invalidResult'});
});
