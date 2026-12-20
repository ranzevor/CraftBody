import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { matchesCropResult } from '../src/contracts/crops.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const position={x:8,y:17,z:10},signal=new AbortController().signal;
const plant={intent:'plant',...position,item:'wheat_seeds',expectedState:'air',desiredState:'wheat[age=0]',face:/** @type {const} */('up')};
const harvest={intent:'harvest',...position,expectedState:'wheat[age=7]'};
const request=(/** @type {string} */ requestKey)=>({requestKey,signal});

test('作物回执按实际外形、完整生长状态校验，未发种植不会凭空扣料',()=>{
  const dug={position,face:'north',hitPoint:{x:8.5,y:17.25,z:10},beforeBlock:'minecraft:carrots[age=7]',
    afterBlock:'minecraft:air',dug:true,sentToServer:true,reason:null};
  const input={...position,expectedState:'carrots'};
  assert.ok(matchesCropResult(input,dug,'achieved'));
  assert.ok(!matchesCropResult(input,{...dug,hitPoint:{...dug.hitPoint,y:17.95}},'achieved'));
  assert.ok(!matchesCropResult(input,{...dug,beforeBlock:'minecraft:carrots[age=7,lit=true]'},'achieved'));
  const refused={position,face:null,hitPoint:null,beforeBlock:null,afterBlock:null,item:'minecraft:wheat_seeds',
    placed:false,sentToServer:false,consumedCount:0,reason:'wrongSoil'};
  assert.ok(matchesCropResult(plant,refused,'unmet'));
  for(const patch of [{reason:null},{consumedCount:1},{consumedCount:null},{sentToServer:true,consumedCount:null}]){
    assert.ok(!matchesCropResult(plant,{...refused,...patch},'unmet'));
  }
  assert.ok(matchesCropResult(plant,{...refused,sentToServer:true,consumedCount:null,reason:'timeout'},'unknown'));
});

test('作物输入遵守地块、种植方向和状态约束，不接受原始交互或其他动作字段',()=>{
  const tool=getPlayerToolSpecs().find(t=>t.name==='operate_block');assert.ok(tool);
  const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
  for(const input of [plant,harvest,{...harvest,face:'west'}, {intent:'plant',...position,item:'carrot'},
    {intent:'harvest',...position,timeoutMs:10000},{...plant,item:'minecraft:nether_wart',desiredState:'nether_wart'}]){
    assert.ok(check(input));assert.deepEqual(validatePlayerParameters(input,'operate_block'),input);
  }
  for(const input of [{...plant,item:''},{...plant,y:17.5},{...plant,face:'north'},{...plant,hand:'off'},
    {...plant,desiredState:'carrots[age=0,age=3]'},{...harvest,desiredState:'air'},{...harvest,button:0},
    {...harvest,item:'bread'},{...harvest,x:30000000},{...harvest,timeoutMs:1},{intent:'plant',...position}]){
    assert.equal(check(input),false,JSON.stringify(input));assert.throws(()=>validatePlayerParameters(input,'operate_block'),{code:'invalidParameters'});
  }
});

test('种植与成熟挖收按本角色和原地块复核，重复请求不再动手，单条矛盾结果不污染列表',async t=>{
  const f=playerApplicationFixture({maxRetained:28});t.after(f.close);
  let calls=0,result=/** @type {object} */({});
  const perform=async()=>{calls++;return createActionResult('achieved',result);};
  Object.assign(f.bots[0],{blockActions:{plant:perform,harvest:perform}});
  /** @param {object} args @param {object} facts */
  async function query(args,facts){
    result=facts;
    const before=calls,source=request('crop-'+calls);
    const accepted=/** @type {any} */(await f.application.call('operate_block',args,source));
    assert.equal(accepted.kind,'accepted');await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(await f.application.call('operate_block',args,source),accepted);
    assert.equal(calls,before+1);
    return /** @type {any} */(await f.application.call('inspect_operations',
      {intent:'status',operationRef:accepted.operation.ref},request('read-'+calls))).data.operation;
  }
  const placed={position,hand:'main',face:'up',hitPoint:{x:8.5,y:16.9375,z:10.5},beforeBlock:'minecraft:air',
    afterBlock:'minecraft:wheat[age=0]',item:'minecraft:wheat_seeds',placed:true,consumedCount:1,sentToServer:true,reason:null};
  const dug={position,hand:'main',face:'north',hitPoint:{x:8.5,y:17.5,z:10},beforeBlock:'minecraft:wheat[age=7]',
    afterBlock:'minecraft:air',dug:true,sentToServer:true,reason:null};
  for(const patch of [{item:'minecraft:carrot'},{afterBlock:'minecraft:wheat[age=1]'},{beforeBlock:'minecraft:stone'},
    {position:{...position,z:11}},{face:'east'},{hitPoint:{...placed.hitPoint,y:17}},{consumedCount:0},{sentToServer:false}]){
    await assert.rejects(query(plant,{...placed,...patch}),{code:'invalidResult'});
  }
  for(const patch of [{dug:false},{beforeBlock:'minecraft:wheat[age=6]'},{beforeBlock:'minecraft:carrots[age=7]'},
    {afterBlock:'minecraft:stone'},{position:{...position,x:9}},{hitPoint:{...dug.hitPoint,y:15}}]){
    await assert.rejects(query(harvest,{...dug,...patch}),{code:'invalidResult'});
  }
  assert.deepEqual((await query(plant,placed)).data,placed);
  assert.deepEqual((await query(harvest,dug)).data,dug);
  const page=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list'},request('page'))).data;
  assert.equal(page.operations.length,calls);
  assert.equal(page.operations.filter((/** @type {any} */ entry)=>entry.outcome==='achieved').length,2);
});
