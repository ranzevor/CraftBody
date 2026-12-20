import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters, PlayerToolError } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const signal=new AbortController().signal;
const position={x:8,y:17,z:10};
const request=(/** @type {string} */ requestKey)=>({requestKey,signal});
const turn=()=>new Promise(done=>setImmediate(done));
const invalid=(/** @type {unknown} */ e)=>e instanceof PlayerToolError&&e.code==='invalidResult';

test('机关操作的条件参数在公开目录与分派入口保持相同判据',()=>{
  const tool=getPlayerToolSpecs().find(t=>t.name==='operate_block');
  const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
  const prefix={...position,intent:'redstone'};
  for(const args of [{operation:'set_state',state:false},{operation:'set_mode',mode:'subtract'},
    {operation:'set_delay',delay:4},{operation:'toggle',hand:'main',face:'north'},
    {operation:'pulse',count:2,durationMs:1000,intervalMs:100}]){
    const input={...prefix,...args};
    assert.ok(check(input));assert.deepEqual(validatePlayerParameters(input,'operate_block'),input);
  }
  for(const args of [{operation:'set_state'},{operation:'set_delay',delay:0},{operation:'set_mode',mode:'toggle'},
    {operation:'toggle',state:false},{operation:'pulse',count:1,intervalMs:100},{operation:'pulse',count:2,state:true},
    {operation:'toggle',timeoutMs:0},{operation:'toggle',allowedWrites:1},{operation:'toggle',x:0.5}]){
    const input={...prefix,...args};
    assert.equal(check(input),false);assert.throws(()=>validatePlayerParameters(input,'operate_block'));
  }
});

test('按原机关、操作和目标核对达标结果，错误详情不拖垮其他操作',async t=>{
  const f=playerApplicationFixture({maxRetained:20});t.after(f.close);
  let result=/** @type {object} */({}),calls=0;
  Object.assign(f.bots[0],{blockActions:{redstone:async()=>{calls++;return createActionResult('achieved',result);}}});
  /** @param {object} input @param {object} facts */
  async function dispatch(input,facts){
    result=facts;
    const key=request('work-'+calls),args={intent:'redstone',...position,...input};
    const accepted=/** @type {any} */(await f.application.call('operate_block',args,key));
    assert.equal(accepted.kind,'accepted');await turn();
    assert.deepEqual(await f.application.call('operate_block',args,key),accepted);
    return {operationRef:accepted.operation.ref};
  }
  const base={position,operation:'toggle',block:'minecraft:lever',hand:'main',face:'up',before:false,after:true,
    sentToServer:true,confirmedInteractions:1,completedPulses:0,restored:null,handStatus:'unchanged',reason:null};
  const toggle={operation:'toggle'};
  const bad=[
    [toggle,{waitedMs:1}], [toggle,{...base,position:{...position,x:9}}],[toggle,{...base,operation:'set_state'}],
    [toggle,{...base,after:false}],[toggle,{...base,sentToServer:false,confirmedInteractions:0}],
    [toggle,{...base,handStatus:'changed'}],[toggle,{...base,handStatus:'unknown'}],
    [{...toggle,face:'north'},base],[{operation:'set_state',state:false},{...base,operation:'set_state'}],
    [{operation:'pulse',count:2},{...base,operation:'pulse',completedPulses:1,confirmedInteractions:2,after:false,restored:true}],
    [{operation:'set_delay',delay:4},{...base,block:'minecraft:repeater',operation:'set_delay',before:1,after:4}]
  ];
  for(const [input,wrong] of bad){
    const target=await dispatch(input,wrong);
    await assert.rejects(f.application.call('inspect_operations',{intent:'status',...target},request('get')),invalid);
    await assert.rejects(f.application.call('control_operations',{intent:'interrupt',...target},request('interrupt')),invalid);
  }
  const goal={operation:'set_state',state:true};
  const good=await dispatch(goal,{...base,operation:'set_state',before:true,hand:null,face:null,sentToServer:false,confirmedInteractions:0});
  const answer=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',...good},request('get')));
  assert.equal(answer.data.operation.outcome,'achieved');
  assert.equal(answer.data.operation.data.sentToServer,false);
  const page=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list'},request('list')));
  assert.equal(page.data.operations.length,bad.length+1);
  for(const entry of page.data.operations){
    if(entry.ref===good.operationRef)assert.equal(entry.outcome,'achieved');
    else {assert.equal(entry.outcome,'unknown');assert.equal(entry.error.code,'INVALID_RESULT');}
  }
  assert.equal(calls,bad.length+1);
});
