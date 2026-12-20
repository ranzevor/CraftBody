import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { matchesDrop } from '../src/contracts/drop.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { playerResultText } from '../web/shared.js';

const args={intent:'drop',item:'stone',from:9,count:2},signal=new AbortController().signal;
const request=(/** @type {string} */ requestKey)=>({requestKey,signal});
const complete={item:'minecraft:stone',fromSlot:9,requestedCount:2,confirmedCount:2,droppedCount:2,
  sentToServer:true,inventoryConfirmed:true,statsConfirmed:true,reason:null};
const pending={...complete,confirmedCount:1,droppedCount:null,reason:'statisticsChanged',statsConfirmed:false};
const partial={...complete,confirmedCount:1,droppedCount:1,reason:'expired'};
const refused={...complete,sentToServer:false,inventoryConfirmed:false,statsConfirmed:false,
  confirmedCount:0,droppedCount:0,reason:'insufficientItems'};

test('丢弃必须明确原槽、物品和数量，不能把省略件数解释为整栈或允许原始点击',()=>{
  const tool=getPlayerToolSpecs().find(t=>t.name==='manage_inventory');assert.ok(tool);
  const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
  const all={intent:'drop',item:'minecraft:stone',from:44,amountMode:'all'};
  for(const valid of [args,all,{...args,count:99,timeoutMs:1000},{...args,count:1,from:36}]){
    assert.ok(check(valid));assert.deepEqual(validatePlayerParameters(valid,tool.name),valid);
  }
  for(const bad of [{...args,from:8},{...all,from:45},{...all,amountMode:'one'},{...args,count:0},
    {...args,amountMode:'all'},{...args,count:100},{...args,count:1.1},{...args,to:17},{...all,windowRef:'box'},
    {...args,item:''},{...all,mode:4},{intent:'drop',from:9,item:'stone'},{intent:'drop',count:1,from:9}]){
    assert.equal(check(bad),false,JSON.stringify(bad));
    assert.throws(()=>validatePlayerParameters(bad,tool.name),{code:'invalidParameters'});
  }
});

test('核对丢弃目标、已确认前缀、实际件数和最后一件的两份独立回执',()=>{
  assert.ok(matchesDrop(complete,'achieved',args));assert.ok(matchesDrop(partial,'partial',args));
  assert.ok(matchesDrop(refused,'unmet',args));assert.ok(matchesDrop(pending,'unknown',args));
  assert.ok(matchesDrop({...pending,sentToServer:null,statsConfirmed:true,reason:'unconfirmed'},'unknown',args));
  assert.ok(matchesDrop({...refused,requestedCount:null},'unmet',{item:'stone',from:9,amountMode:'all'}));
  for(const [row,outcome] of /** @type {const} */([
    [partial,'unmet'],[refused,'partial'],[complete,'unmet'],[complete,'partial'],[pending,'partial'],
    [{...pending,droppedCount:1},'unknown'],[{...partial,reason:'unconfirmed'},'unknown'],
    [{...pending,sentToServer:false},'unknown'],[{...partial,droppedCount:0},'partial'],
    [{...complete,inventoryConfirmed:false},'achieved'],[{...complete,statsConfirmed:false},'achieved'],
    [{...complete,sentToServer:null},'achieved'],[{...complete,fromSlot:10},'achieved'],
    [{...complete,item:'minecraft:dirt'},'achieved'],[{...complete,requestedCount:3},'achieved']
  ]))assert.ok(!matchesDrop(row,outcome,args),JSON.stringify(row));
});

test('丢弃受理时绑定本人原槽，同键查询不再领取或执行，统计冲突与未确认总数可读',async t=>{
  const f=playerApplicationFixture({defaultBot:null});t.after(f.close);
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles'))).data.roles;
  const roleRef=roles[0].roleRef;
  let preparations=0,writes=0;
  Object.assign(f.bots[0],{inventoryActions:{prepareDrop:(/** @type {unknown} */ value)=>{
    preparations++;assert.deepEqual(value,{item:'stone',from:9,count:2});
    return async()=>{writes++;return createActionResult('unknown',pending);};
  }}});
  const call=(/** @type {object} */ input)=>f.application.call('manage_inventory',input,request('drop-1'));
  await assert.rejects(call(args),{code:'roleRequired'});
  const accepted=/** @type {any} */(await call({...args,roleRef}));
  assert.equal(accepted.kind,'accepted');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(await call({...args,roleRef}),accepted);
  const query={intent:'status',roleRef,operationRef:accepted.operation.ref};
  await assert.rejects(f.application.call('inspect_operations',{...query,roleRef:roles[1].roleRef},request('other')));
  const result=/** @type {any} */(await f.application.call('inspect_operations',query,request('own')));
  const op=result.data.operation;
  assert.equal(op.outcome,'unknown');assert.deepEqual(op.data,pending);
  assert.equal(op.error.code,'EFFECT_UNCONFIRMED');assert.equal(op.error.retry,'inspect_first');
  assert.match(op.error.message,/不能自动重试/);
  const text=playerResultText(result);
  assert.match(text,/丢弃统计与预期单件变化不符/);assert.match(text,/已确认件数　1/);
  assert.match(text,/累计丢弃　尚未确认/);assert.match(text,/minecraft:stone/);
  assert.deepEqual([preparations,writes],[1,1]);
});

test('收尾存在未知效果时仍可查到两件已核对的丢弃事实',async t=>{
  const f=playerApplicationFixture({unknownEffects:true});t.after(f.close);
  Object.assign(f.bots[0],{inventoryActions:{prepareDrop:()=>async()=>createActionResult('achieved',complete)}});
  const accepted=/** @type {any} */(await f.application.call('manage_inventory',args,request('finish')));
  await new Promise(resolve=>setImmediate(resolve));
  const op=/** @type {any} */(await f.application.call('inspect_operations',
    {intent:'status',operationRef:accepted.operation.ref},request('read'))).data.operation;
  assert.equal(op.outcome,'unknown');assert.deepEqual(op.data,complete);assert.equal(op.error.code,'EFFECT_UNCONFIRMED');
  const list=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list'},request('list')));
  assert.equal(list.data.operations[0].error.code,'EFFECT_UNCONFIRMED');
});
