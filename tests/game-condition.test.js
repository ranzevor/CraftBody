import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters, PlayerToolError } from '../src/application/playerTools.js';
import { conditionMet } from '../src/contracts/game-condition.js';
import { waitForCondition } from '../src/application/waitForCondition.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerResultText, argumentOptions, formArguments } from '../web/shared.js';

const signal=new AbortController().signal;
const maximumStack=2147483647,maximumStock=37*maximumStack;
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const rule=getPlayerToolSpecs().find(t=>t.name==='wait_for').inputSchema;
const args={intent:'condition',condition:'inventory_count',item:'bread',comparison:'at_least',threshold:2};
const position={x:0,y:70,z:1},block={intent:'condition',condition:'block_state',...position,expectedState:'lever[powered=true]'};
const clockGoal={intent:'condition',condition:'day_time',fromTick:23000,toTick:1000};
const error=(/** @type {string} */ code)=>(/** @type {unknown} */ e)=>e instanceof PlayerToolError&&e.code===code;

/** @param {import('node:test').TestContext} t @param {boolean} [observeHealth] */
function setup(t,observeHealth=true){
  const clock=new FakeClock(),f=playerApplicationFixture({clock,observeHealth,maxRetained:32});
  t.after(f.close);
  let id=0;
  /** @param {string} name @param {object} input @param {string} [key] */
  const call=async(name,input,key)=>/** @type {any} */(await f.application.call(name,input,{requestKey:key??'read-'+(++id),signal}));
  /** @param {object} input @param {string} [key] */
  async function start(input,key){
    const receipt=await call('wait_for',input,key);
    assert.equal(receipt.kind,'accepted');await turn();
    return /** @type {string} */(receipt.operation.ref);
  }
  /** @param {string} operationRef */
  const read=async operationRef=>(await call('inspect_operations',{intent:'status',operationRef})).data.operation;
  /** @param {number} ms */
  async function step(ms){clock.advanceTo(clock.nowMonoMs()+ms);await turn();}
  return {...f,clock,start,call,read,step};
}

test('条件等待的目录和实际参数契约逐项收窄，不能订阅内部事件或跨条件混填',()=>{
  const check=new Ajv2020({strict:true}).compile(rule);
  for(const value of [args,block,clockGoal,{intent:'duration',durationMs:10},{...args,threshold:0,comparison:'at_most'},
    {intent:'condition',condition:'rain',raining:false},{intent:'condition',condition:'health',threshold:2.5},
    {intent:'condition',condition:'entity_visible',entityRef:'mine',roleRef:'one'},
    {intent:'condition',condition:'experience_level',threshold:0,timeoutMs:101},
    {intent:'condition',condition:'food',threshold:20,comparison:'equal'}]){
    assert.equal(check(value),true,JSON.stringify(value));
    assert.deepEqual(validatePlayerParameters(value,'wait_for'),value);
  }
  for(const value of [{...args,threshold:1.5},{...args,durationMs:2},{...args,item:''},{...args,comparison:'equals'},
    {...args,item:'foo\n'},{...block,threshold:3},{...block,expectedState:'lever[powered=true,powered=true]'},
    {...clockGoal,comparison:'equal'},{...clockGoal,fromTick:24000},{intent:'condition',condition:'food',threshold:21},
    {intent:'condition',condition:'experience_level',threshold:-1},{intent:'condition',condition:'inventory_count',threshold:0},
    {intent:'condition',condition:'entity_visible',entityRef:'x'.repeat(65)},{intent:'condition',condition:'rain'},
    {intent:'condition',condition:'health',threshold:2,roleRef:null},{intent:'condition',condition:'wire_event'}]){
    assert.equal(check(value),false,JSON.stringify(value));
    assert.throws(()=>validatePlayerParameters(value,'wait_for'),error('invalidParameters'));
  }
});

test('直接结果、操作详情和中断目标拒绝错误类型、越界和与终态矛盾的条件读数',()=>{
  const ajv=new Ajv2020({strict:true});
  const published=new Map(['wait_for','inspect_operations','control_operations'].map(name=>
    [name,ajv.compile(JSON.parse(JSON.stringify(getPlayerToolSpecs().find(t=>t.name===name).outputSchema)))]));
  const operation={ref:'own',state:'completed'};
  const values=/** @type {[string,string,unknown,boolean][]} */([
    ['rain','met',false,true],['entity_visible','met',true,true],['block_state','met','minecraft:stone',true],
    ['food','met',20,true],['health','met',0.5,true],['day_time','met',23999,true],
    ['inventory_count','met',0,true],['experience_level','met',3,true],
    ['inventory_count','met',maximumStack+1,true],['inventory_count','met',maximumStock,true],
    ['inventory_count','met',maximumStock+1,false],['inventory_count','met',1.5,false],
    ['experience_level','met',maximumStack,true],['experience_level','met',maximumStack+1,false],
    ['rain','met','not weather',false],['entity_visible','met',false,false],['day_time','met',24000,false],
    ['health','expired',true,false],['block_state','met','not a block',false],['food','met',21,false],
    ['experience_level','met',0.3,false],['inventory_count','met',-4,false],['rain','met',null,false],
    ['block_state','met','',false],['block_state','met','lever[powered=true,powered=false]',false],
    ['rain','met\n',true,false],['rain\u001e','met',true,false]
  ]);
  for(const [condition,conditionStatus,observed,valid] of values){
    const data={condition,conditionStatus,observed,waitedMs:1};
    const direct={kind:'result',outcome:'achieved',operation,data};
    const detail={...operation,outcome:'achieved',data};
    const status={kind:'result',outcome:'achieved',data:{operation:detail,acknowledged:false}};
    const control={kind:'result',outcome:'not_applicable',data:{targetOperation:detail,changed:false}};
    const stop={kind:'result',outcome:'achieved',data:{stopped:true,stoppedDirectInput:false,cancelledQueuedCount:0,
      interruptedOperation:detail,message:null}};
    for(const [name,intent,output] of /** @type {const} */([['wait_for','condition',direct],
      ['inspect_operations','status',status],['control_operations','interrupt',control],['control_operations','stop_motion',stop]])){
      const validate=published.get(name);
      assert.ok(validate);
      assert.equal(validate(output),valid,name+' '+JSON.stringify(data));
      if(valid)assert.deepEqual(validatePlayerResult(name,output,intent),output);
      else assert.throws(()=>validatePlayerResult(name,output,intent));
    }
  }
  const expiredData={condition:'entity_visible',conditionStatus:'expired',observed:null,waitedMs:0};
  for(const [state,outcome,conditionStatus,observed,valid] of /** @type {const} */([
    ['completed','achieved','met',true,true],['completed','achieved','expired',null,false],
    ['failed','unmet','met',true,false],['failed','unmet','expired',null,true],
    ['interrupted','unmet','met',true,false],['interrupted','unmet','interrupted',null,true],
    ['failed','unmet','timed_out',null,true],['failed','unmet','session_changed',null,true],
    ['completed','achieved','interrupted',null,false],['failed','unmet','other',null,false]
  ])){
    const data={...expiredData,conditionStatus,observed};
    const detail={ref:operation.ref,state,outcome,data};
    const direct={kind:'result',operation:{ref:operation.ref,state},outcome,data};
    const status={kind:'result',outcome:'achieved',data:{operation:detail,acknowledged:false}};
    const control={kind:'result',outcome:'not_applicable',data:{targetOperation:detail,changed:false}};
    const stop={kind:'result',outcome:'achieved',data:{stopped:true,stoppedDirectInput:false,cancelledQueuedCount:0,
      interruptedOperation:detail,message:null}};
    for(const [name,intent,reply] of /** @type {const} */([['wait_for','condition',direct],['inspect_operations','status',status],
      ['control_operations','interrupt',control],['control_operations','stop_motion',stop]])){
      assert.equal(published.get(name)?.(reply),valid,name+' '+state+' '+conditionStatus);
      if(valid)assert.deepEqual(validatePlayerResult(name,reply,intent),reply);
      else assert.throws(()=>validatePlayerResult(name,reply,intent));
    }
  }
  for(const [condition,observed,valid] of /** @type {const} */([['entity_visible',null,true],['entity_visible',true,false],['food',null,false]])){
    const data={...expiredData,condition,observed};
    const expired={...operation,state:'failed',outcome:'unmet',data};
    const result={kind:'result',outcome:'achieved',data:{operation:expired,acknowledged:false}};
    assert.equal(published.get('inspect_operations')?.(result),valid);
    if(valid)assert.deepEqual(validatePlayerResult('inspect_operations',result,'status'),result);
    else assert.throws(()=>validatePlayerResult('inspect_operations',result,'status'));
  }
});

test('跨日区间包含两端，数值比较不把未知或非有限值当成零',()=>{
  const day=/** @type {const} */({condition:'day_time',fromTick:23990,toTick:1});
  for(const v of [0,1,23990,23999])assert.equal(conditionMet(day,v),true);
  for(const v of [null,2,-1,23989,24000,NaN])assert.equal(conditionMet(day,v),false);
  const value=/** @type {const} */({condition:'food',comparison:'at_most',threshold:0});
  for(const v of [null,false,'0',NaN,-1,Infinity])assert.equal(conditionMet(value,v),false);
  assert.equal(conditionMet(value,0),true);
  for(const condition of /** @type {const} */(['experience_level','inventory_count'])){
    const goal=condition==='inventory_count'?{condition,item:'bread',threshold:maximumStack}:{condition,threshold:maximumStack};
    const maximum=condition==='experience_level'?maximumStack:maximumStock;
    assert.equal(conditionMet(goal,maximum),true);
    assert.equal(conditionMet(goal,maximum+1),false);
  }
});

test('库存条件的跨格合计值保留到终态，摘要保持完成，控制回执复用原读数',async t=>{
  const f=setup(t),bot=f.bots[0];
  const stacks=Array.from({length:37},(_,i)=>({slot:9+i,count:maximumStack}));
  Object.assign(bot,{observations:{...bot.observations,classify:()=>({
    status:'complete',windowRef:null,reason:null,emptySlots:[],unknownSlots:[],
    groups:[{item:'minecraft:bread',count:maximumStock,maxStackSize:64,likeSlot:null,food:true,stackable:true,
      durable:false,container:false,stacks}]
  })}});
  const ref=await f.start({...args,threshold:maximumStack});
  const detail=await f.read(ref);
  assert.equal(detail.state,'completed');
  assert.equal(detail.outcome,'achieved');
  assert.equal(detail.data.observed,maximumStock);
  const list=await f.call('inspect_operations',{intent:'list',includeFinished:true});
  assert.deepEqual(list.data.operations,[{ref,state:'completed',outcome:'achieved'}]);
  const control=await f.call('control_operations',{intent:'interrupt',operationRef:ref});
  assert.equal(control.data.changed,false);
  assert.deepEqual(control.data.targetOperation,detail);
  const original=bot.queue;
  const first=original.list()[0];
  const invalid={...first,result:{...detail.data,observed:maximumStock+1}};
  Object.assign(bot,{queue:{...original,list:()=>[invalid],get:()=>invalid}});
  try{
    const [summary]=(await f.call('inspect_operations',{intent:'list',includeFinished:true})).data.operations;
    assert.equal(summary.ref,ref);assert.equal(summary.state,'failed');assert.equal(summary.outcome,'unknown');
    assert.equal(summary.error.code,'INVALID_RESULT');assert.equal(Object.hasOwn(summary,'data'),false);
    await assert.rejects(f.read(ref),error('invalidResult'));
    await assert.rejects(f.call('control_operations',{intent:'interrupt',operationRef:ref}),error('invalidResult'));
  }finally{Object.assign(bot,{queue:original});}
  assert.deepEqual(await f.read(ref),detail);
});

test('库存按真实组件分组求和，未确认的槽位不满足零库存。重复请求只排一次',async t=>{
  const f=setup(t),bot=f.bots[0];
  let complete=false,count=1;
  const stack=(/** @type {number} */ slot)=>({item:'minecraft:bread',count:1,maxStackSize:64,likeSlot:slot,stacks:[{slot,count:1}],
    food:true,stackable:true,durable:false,container:false});
  Object.assign(bot,{observations:{...bot.observations,classify:(/** @type {any} */ filter)=>{
    assert.deepEqual(filter,{item:'minecraft:bread'});
    return {status:complete?'complete':'partial',windowRef:null,reason:complete?null:'itemStackUnavailable',
      emptySlots:[],unknownSlots:complete?[]:[42],groups:complete?[stack(9),...(count>1?[stack(10)]:[])]:[]};
  }}});
  const pending=await f.start({...args,threshold:0,comparison:'equal',timeoutMs:60});
  assert.equal((await f.read(pending)).state,'running');
  await f.step(60);
  const expired=await f.read(pending);
  assert.equal(expired.error.code,'BUDGET_EXCEEDED');assert.equal(expired.data.observed,null);
  assert.equal(expired.data.conditionStatus,'timed_out');
  complete=true;
  const ref=await f.start(args,'stock');
  assert.equal(await f.start(args,'stock'),ref);
  await assert.rejects(f.call('wait_for',{...args,threshold:3},'stock'),error('requestConflict'));
  assert.equal((await f.read(ref)).state,'running');
  count=2;await f.step(50);
  const op=await f.read(ref);
  assert.equal(op.state,'completed');assert.equal(op.outcome,'achieved');
  assert.deepEqual(op.data,{condition:'inventory_count',conditionStatus:'met',observed:2,waitedMs:50});
});

test('未同步的饥饿和经验保持等待，真实零值可达成。排队取消与运行中断都收回定时任务',async t=>{
  const f=setup(t,false);
  const food=await f.start({intent:'condition',condition:'food',comparison:'equal',threshold:0});
  assert.equal((await f.read(food)).state,'running');
  const level={intent:'condition',condition:'experience_level',threshold:0};
  const queued=await f.start(level);
  assert.equal((await f.read(queued)).state,'queued');
  const cancelled=await f.call('control_operations',{intent:'cancel',operationRef:queued});
  assert.equal(cancelled.data.changed,true);
  f.bots[0].player.applyHealth({sequence:5,health:10,food:0,saturation:0});
  await f.step(50);
  assert.equal((await f.read(food)).data.observed,0);
  assert.equal((await f.read(queued)).state,'cancelled');
  const running=await f.start(level);
  assert.equal((await f.read(running)).state,'running');
  await f.call('control_operations',{intent:'interrupt',operationRef:running});await turn();
  const op=await f.read(running);
  assert.equal(op.state,'interrupted');assert.equal(op.data.conditionStatus,'interrupted');
  assert.equal(f.clock.pendingCount,0);
});

test('只对当前角色可见的原坐标、维度与状态作匹配。等候期间仍可读取其他游戏状态',async t=>{
  const f=setup(t),bot=f.bots[0];
  const state='minecraft:lever[face=wall,facing=north,powered=true]';
  const observed={position,dimension:'minecraft:overworld',block:state,face:'north',reason:null,
    coverage:{complete:true,strategy:'direct_line_of_sight'}};
  let seen=/** @type {object} */({...observed,reason:'not_visible'});
  Object.assign(bot,{observations:{...bot.observations,block:()=>seen}});
  const ref=await f.start(block);
  assert.equal((await f.read(ref)).state,'running');
  const survival=await f.call('get_game_context',{intent:'survival'});
  assert.equal(survival.data.survival.food,18);
  for(const change of [{position:{...position,y:69}},{dimension:'other'},{block:'minecraft:lever[powered=false]'},
    {coverage:{...observed.coverage,complete:false}}]){
    seen={...observed,...change};await f.step(50);
    assert.equal((await f.read(ref)).state,'running');
  }
  seen=observed;await f.step(50);
  assert.deepEqual((await f.read(ref)).data,{condition:'block_state',conditionStatus:'met',waitedMs:250,observed:state});
});

test('引用失效不等待同名替换，跨角色使用也不能取得实例信息',async t=>{
  const f=setup(t);
  let visible=false;
  for(const b of f.bots)Object.assign(b,{openEntityObservation:()=>({
    read:(/** @type {string} */ ref)=>b.name==='B'||ref!=='own'?{status:'expired',dimension:null,entity:null}:
      visible?{status:'observed',dimension:'minecraft:overworld',entity:{entityRef:ref}}:
        {status:'not_visible',dimension:'minecraft:overworld',entity:null},dispose(){}
  })});
  const input={intent:'condition',condition:'entity_visible',entityRef:'own'};
  const roles=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  const other=await f.start({...input,roleRef:roles[1].roleRef});
  await assert.rejects(f.read(other),error('operationNotFound'));
  const gone=(await f.call('inspect_operations',{intent:'status',roleRef:roles[1].roleRef,operationRef:other})).data.operation;
  assert.equal(gone.outcome,'unmet');assert.equal(gone.data.conditionStatus,'expired');
  assert.equal(gone.data.observed,null);
  const ref=await f.start(input);
  assert.equal((await f.read(ref)).state,'running');
  visible=true;await f.step(50);
  assert.equal((await f.read(ref)).data.observed,true);
});

test('最终匹配与实际耗时使用同一个读后时刻，不能把期限当成达成时刻',async t=>{
  const f=setup(t),bot=f.bots[0],session=bot.session.inspect();
  for(const after of [9,10]){
    const readings=[0,0,after];
    const clock={...f.clock,nowMonoMs:()=>readings.shift()??10};
    const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */({
      ...session,clock,signal,deadlineMonoMs:10
    }));
    const action=await waitForCondition({condition:'rain',raining:false},context,session,{
      observations:{...bot.observations,world:()=>({world:{dimension:session.dimensionRef,weather:{raining:false}}})},
      getSession:bot.session.inspect,entity:()=>assert.fail(),inventoryCount:()=>assert.fail()
    });
    const data=/** @type {any} */(action.data);
    assert.equal(action.outcome,after===9?'achieved':'unmet');
    assert.equal(data.conditionStatus,after===9?'met':'timed_out');
    assert.equal(data.waitedMs,after);
  }
});

test('天气的未同步与停雨分开，原角色换维度后停止等待',async t=>{
  const f=setup(t),bot=f.bots[0];
  const weather=/** @type {{raining:boolean|null}} */({raining:null});
  const world={dimension:'minecraft:overworld',weather,time:{dayTick:4000}};
  Object.assign(bot,{observations:{...bot.observations,world:()=>({world})}});
  const ref=await f.start({intent:'condition',condition:'rain',raining:false});
  assert.equal((await f.read(ref)).state,'running');
  weather.raining=false;await f.step(50);
  assert.equal((await f.read(ref)).data.observed,false);
  let dimensionEpoch=1;
  const original=bot.session.inspect;
  Object.assign(bot.session,{inspect:()=>({...original(),dimensionEpoch})});
  const late=await f.start(clockGoal);
  dimensionEpoch=2;world.time.dayTick=0;await f.step(50);
  const result=await f.read(late);
  assert.equal(result.outcome,'unmet');assert.equal(result.data.conditionStatus,'session_changed');
});

test('Web 条件表单保持读数类型，显示游戏事实且不暴露内部字段',()=>{
  const {properties}=rule.oneOf.find((/** @type {any} */ v)=>v.properties.intent.const==='condition');
  assert.deepEqual(formArguments(properties,[['condition','rain'],['raining','false']]),{condition:'rain',raining:false});
  assert.equal(argumentOptions('condition',properties.condition,true)?.length,8);
  const text=playerResultText({kind:'result',outcome:'achieved',data:{condition:'food',conditionStatus:'met',observed:0,waitedMs:50}});
  assert.match(text,/条件已满足/);assert.match(text,/读数　0/);assert.match(text,/50 毫秒/);
  const detail=playerResultText({kind:'result',outcome:'achieved',data:{status:'observed',survival:{
    airSupply:null,experience:{level:4,progress:.5,totalReported:15},activeEffects:[{effect:'minecraft:speed',amplifier:0,durationTicks:80}]}}});
  assert.match(detail,/升级进度 50%/);assert.match(detail,/服务器报告的总经验 15/);assert.match(detail,/minecraft:speed/);
  assert.match(detail,/氧气（刻）　未知/);
});
