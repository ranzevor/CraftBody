import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { observeMorning, observeSleeping, sleepingCorrection } from '../src/bootstrap/restTransport.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { dismountResult } from '../src/contracts/dismount.js';
import { initialRest, matchesRest, restResult } from '../src/contracts/rest.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const point={x:8,y:17,z:10};
const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
/** @param {import('../src/contracts/rest.js').RestGoal} goal @returns {import('../src/contracts/rest.js').RestData} */
function facts(goal){
  const anchor=goal==='charge'||goal==='set';
  return {...initialRest({goal,...point}),sentToServer:true,face:'up',hand:'main',
    hitPoint:{x:8.5,y:anchor?18:17.5625,z:10.5},block:anchor?'minecraft:respawn_anchor[charges=2]':'minecraft:red_bed[part=foot,facing=south,occupied=false]',
    chargesBefore:anchor?2:null,chargesAfter:anchor?(goal==='set'?2:3):null,consumedCount:goal==='charge'?1:0,
    slept:anchor?null:true,daylight:goal==='day'?true:null,awake:anchor?null:goal==='day',spawnSet:goal==='set'?true:null};
}

test('下车与起床共用请求标识并按角色隔离，同键并发和重放不重新执行',async t=>{
  const f=playerApplicationFixture({defaultBot:null});t.after(f.close);
  const call=f.application.call;
  const roles=/** @type {any} */(await call('get_game_context',{intent:'roles'},request('roles'))).data.roles;
  const roleRef=roles[0].roleRef;
  let calls=0;
  for(const bot of f.bots)Object.assign(bot,{dismountControl:{async dismount(/** @type {number} */ budget){
    calls++;assert.equal(bot.name,'A');assert.equal(budget,1000);return dismountResult('dismountUnconfirmed');
  }}});
  const run=(/** @type {object} */ extra)=>call('interact_entity',{intent:'dismount',...extra},request('exit'));
  await assert.rejects(run({}),{code:'roleRequired'});
  const [first,second]=await Promise.all([run({roleRef}),run({roleRef})]);
  assert.equal(first.kind,'result');assert.equal(first.outcome,'unknown');
  assert.deepEqual(first,second);assert.deepEqual(await run({roleRef,timeoutMs:1000}),first);
  await assert.rejects(run({roleRef,timeoutMs:100}),{code:'requestConflict'});
  await assert.rejects(run({roleRef:roles[1].roleRef}),{code:'requestConflict'});
  await assert.rejects(call('operate_block',{intent:'wake',roleRef},request('exit')),{code:'requestConflict'});
  await assert.rejects(call('wait_for',{intent:'duration',roleRef,durationMs:50},request('exit')),{code:'requestConflict'});
  assert.equal(calls,1);assert.equal(f.application.getAcceptedOperation?.('exit'),null);
});

test('睡眠和个人重生点的站位约束、默认目标与小帧目录一致',()=>{
  for(const maxBytes of [15744,65536]){
    const tool=getPlayerToolSpecs({maxBytes}).find(t=>t.name==='operate_block');assert.ok(tool);
    const accept=new Ajv2020({strict:true}).compile(tool.inputSchema);
    for(const intent of ['sleep','spawn_point']){
      const [goal,alternate,bad]=intent==='sleep'?['sleep','day','charge']:['set','charge','sleep'];
      for(const extra of [{},{...point},{radius:16,fixedPosition:true},{radius:1,goal},{...point,goal:alternate,timeoutMs:5000}]){
        const input={intent,...extra};assert.ok(accept(input),JSON.stringify(input));
        assert.deepEqual(validatePlayerParameters(input,tool.name),input);
      }
      for(const extra of [{x:0},{y:0,z:1},{...point,radius:1},{radius:17},{radius:0},{goal:bad},{timeoutMs:1},{hand:'off'},{fixedPosition:1}]){
        const input={intent,...extra};
        assert.equal(accept(input),false,JSON.stringify(input));
        assert.throws(()=>validatePlayerParameters(input,tool.name),{code:'invalidParameters'});
      }
    }
  }
});

test('入睡不是白天，充能不能替代设点，单边消耗不会被填成零',()=>{
  for(const goal of /** @type {const} */(['sleep','day','set','charge'])){
    const valid=facts(goal),intent=goal==='sleep'||goal==='day'?'sleep':'spawn_point';
    assert.equal(matchesRest(valid,'achieved',{goal,...point}),true);
    assert.equal(matchesRest(valid,'achieved',{goal,...point,y:18}),false);
    const receipt={kind:'result',operation:{ref:'rest',state:'completed'},outcome:'achieved',data:valid};
    for(const pick of [intent,undefined]){
      validatePlayerResult('operate_block',receipt,pick);
      for(const change of [{sentToServer:false},{face:null},{hitPoint:{x:-1,y:17,z:10}},
        goal==='day'?{awake:false}:goal==='sleep'?{slept:null}:goal==='set'?{spawnSet:null}:{chargesAfter:2}])
        assert.throws(()=>validatePlayerResult('operate_block',{...receipt,data:{...valid,...change}},pick));
    }
  }
  const night={...facts('day'),daylight:null,awake:false};
  const interrupted=restResult(night,'day_pending');
  assert.equal(interrupted.outcome,'partial');assert.ok(matchesRest({...night,reason:'day_pending'},'partial'));
  const fuel={...facts('charge'),consumedCount:null,reason:'charge_unconfirmed'};
  assert.ok(matchesRest(fuel,'unknown'));assert.ok(!matchesRest({...fuel,consumedCount:0},'unknown'));
  assert.ok(!matchesRest({...facts('charge'),spawnSet:true},'achieved'));
  assert.ok(!matchesRest({...facts('set'),chargesAfter:3},'achieved'));
});

test('收尾隔离或仍有未知效果时保留已经看到的充能与睡眠，操作详情可以继续查询',()=>{
  for(const goal of /** @type {const} */(['charge','day','sleep','set'])){
    const data=facts(goal);
    for(const status of /** @type {const} */(['settled','isolated','timeout'])){
      const action=restResult(data,null);
      assert.equal(action.outcome,'achieved');
      const receipt=settleActionResult(action,{status,unknownEffects:status==='settled'?null:[],
        releasedResources:[],confirmedChanges:[],issues:[]});
      assert.equal(receipt.outcome,'unknown');assert.deepEqual(receipt.data,{...data,reason:'unconfirmed'});
      const operation={ref:'rest',state:'failed',error:{code:'EFFECT_UNCONFIRMED',message:'请查询',retry:'inspect_first'},...receipt};
      validatePlayerResult('inspect_operations',{kind:'result',outcome:'achieved',data:{operation,acknowledged:false}},'status');
    }
  }
});

test('床头先于姿态只确认位置，后续原床的真实睡眠姿态才达标',()=>{
  const data=initialRest({goal:'sleep',...point}),w={data,floor:100,bedSequence:101,poseSequence:0};
  const state={position:point,sleeping:true,bedSequence:101,poseSequence:102};
  assert.equal(observeSleeping(w,point,null),false);
  assert.equal(observeSleeping(w,point,{...state,poseSequence:100}),false);
  assert.equal(observeSleeping(w,point,{...state,position:{...point,x:9}}),false);
  assert.equal(observeSleeping(w,point,{...state,bedSequence:102}),false);
  assert.equal(data.slept,null);
  assert.ok(observeSleeping(w,point,state));
  assert.equal(data.slept,true);assert.equal(data.awake,false);assert.equal(data.daylight,null);
  assert.equal(w.poseSequence,102);
});

test('床头睡姿坐标只接受同床的绝对回显，床旁离床、不同线序和相对坐标不能冒用',()=>{
  const head={x:8,y:17,z:11},state={position:head,sleeping:true,bedSequence:8,poseSequence:8};
  const input={sequence:10,teleportId:5,x:8.5,y:17.6875,z:11.5,flags:0,yaw:0,pitch:0};
  assert.equal(sleepingCorrection(input,state,head,8),true);
  for(const change of [{x:7.5,y:17},{y:17.6874},{z:10.5},{sequence:8},{flags:1},{flags:2},{flags:4}])
    assert.equal(sleepingCorrection({...input,...change},state,head,8),false);
  for(const change of [{position:null},{sleeping:false},{bedSequence:7},{position:{...head,z:10}}])
    assert.equal(sleepingCorrection(input,{...state,...change},head,8),false);
  assert.equal(sleepingCorrection(input,null,head,8),false);
  assert.equal(sleepingCorrection(null,state,head,8),false);
});

test('两次轮询间分包入睡，床头回显只能提交新睡姿，仍须新白天和真实离床',()=>{
  const head={x:8,y:17,z:11},night={dayTick:14000,daylightCycle:true};
  const data=facts('day'),w={data,floor:7,bedSequence:8,poseSequence:0,enteredTime:night};
  data.slept=null;data.awake=null;data.daylight=null;
  const input={sequence:10,teleportId:5,x:8.5,y:17.6875,z:11.5,flags:0,yaw:0,pitch:0};
  const state={position:head,sleeping:true,bedSequence:8,poseSequence:9};
  assert.equal(observeSleeping(w,head,{...state,poseSequence:7}),false);
  assert.ok(sleepingCorrection(input,state,head,w.bedSequence)&&observeSleeping(w,head,state));
  assert.deepEqual([w.poseSequence,data.slept,data.awake],[9,true,false]);
  assert.equal(observeMorning(w,state,night),null);
  const day={...night,dayTick:0},wait=observeMorning(w,state,day);
  assert.ok(wait&&'pending' in wait);
  const result=observeMorning(w,{sleeping:false,position:null,bedSequence:12,poseSequence:11},day);
  assert.ok(result&&'outcome' in result&&result.outcome==='achieved');
});

test('等待白天可跨过姿态与床位不同步的中间帧，离床早于时刻时保留最新读数',()=>{
  const night={dayTick:14000,daylightCycle:true},morning={...night,dayTick:0};
  for(const timeFirst of [true,false]){
    const data=facts('day');data.awake=false;data.daylight=null;
    const row={data,enteredTime:night,bedSequence:20,poseSequence:19};
    const first=observeMorning(row,null,timeFirst?morning:night);
    assert.ok(first&&'pending' in first);assert.equal(first.pending.outcome,'partial');
    assert.equal(data.awake,null);
    const state={sleeping:false,position:null,bedSequence:23,poseSequence:24};
    if(!timeFirst){
      const second=observeMorning(row,state,night);
      assert.ok(second&&'pending' in second);
      assert.equal(/** @type {any} */(second.pending.data).awake,true);
      assert.equal(data.daylight,null);
    }
    const result=observeMorning(row,state,morning);
    assert.ok(result&&'outcome' in result);
    assert.equal(result.outcome,'achieved');
  }
});

test('排队后窗口改变时不点设施；伪造目标的回执不能污染同一角色的其他操作',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  let generation=0,count=0;
  const bot=f.bots[0],call=f.application.call;
  Object.assign(bot,{itemActions:{currentWindowGeneration:()=>generation},blockActions:{
    async rest(/** @type {import('../src/contracts/rest.js').RestRequest} */ input){
      count++;
      return createActionResult('achieved',{...facts(input.goal),position:{...point,x:9},hitPoint:{x:9.5,y:17.5,z:10.5}});
    }
  }});
  const wait=await call('wait_for',{intent:'duration',durationMs:100},request('wait'));
  assert.equal(wait.kind,'accepted');
  const run=(/** @type {string} */ key)=>call('operate_block',{intent:'sleep',...point},request(key));
  const first=/** @type {any} */(await run('first'));
  assert.equal(first.kind,'accepted');generation++;
  await new Promise(resolve=>setImmediate(resolve));clock.advanceTo(100);await new Promise(resolve=>setImmediate(resolve));
  const status=(/** @type {string} */ ref)=>call('inspect_operations',{intent:'status',operationRef:ref},request('check-'+ref));
  const unchanged=/** @type {any} */(await status(first.operation.ref)).data.operation;
  assert.equal(unchanged.outcome,'unmet');assert.equal(unchanged.data.reason,'window_changed');assert.equal(count,0);
  assert.deepEqual(await run('first'),first);
  const wrong=/** @type {any} */(await run('second'));
  await new Promise(resolve=>setImmediate(resolve));assert.equal(count,1);
  await assert.rejects(status(wrong.operation.ref),{code:'invalidResult'});
  const list=/** @type {any} */(await call('inspect_operations',{intent:'list',includeFinished:true},request('list')));
  const rejected=list.data.operations.find((/** @type {any} */ op)=>op.ref===wrong.operation.ref);
  assert.equal(rejected.outcome,'unknown');assert.equal(rejected.error.code,'INVALID_RESULT');
  assert.deepEqual(/** @type {any} */(await status(first.operation.ref)).data.operation,unchanged);
});
