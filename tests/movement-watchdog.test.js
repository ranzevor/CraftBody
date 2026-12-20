import test from 'node:test';
import assert from 'node:assert/strict';
import {createMovementWatchdog} from '../src/safety/movementWatchdog.js';
import {createWorkActivity} from '../src/safety/workActivity.js';
import {FakeClock} from './helpers/fakeClock.js';

/** @param {import('../src/safety/movement.js').MovementPolicy} [policy] */
function fixture(policy={windowMs:3000,minimumDisplacementBlocks:2}) {
  const clock=new FakeClock();
  /** @type {import('../src/contracts/kernel.js').SessionScope} */
  let scope={sessionRef:'body',epoch:1,dimensionEpoch:1,executionGeneration:1};
  const controller=new AbortController();
  /** @type {import('../src/contracts/kernel.js').ActionContext} */
  const context={...scope,contextRef:'ctx',operationRef:'op',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['motion']},signal:controller.signal,clock,deadlineMonoMs:10000,operationDeadlineMonoMs:10000};
  /** @type {import('../src/contracts/kernel.js').PositionObservation} */
  let observation={value:{x:0,y:0,z:0},reason:null,coverage:{validFromMonoMs:0,validUntilMonoMs:10000,continuityRef:'physical'},stateRevision:1,sampledMonoMs:0,epoch:1,dimensionEpoch:1};
  /** @type {{startMonoMs:number,endMonoMs:number}[]} */
  let work=[];let active=false;let hardDeadline=0;let finishable=false;
  /** @type {string[]} */
  const failures=[];
  const watchdog=createMovementWatchdog({policy,clock,getScope:()=>scope,validateContext:ctx=>ctx===context&&!ctx.signal.aborted?{valid:true}:{valid:false,reason:'invalidContext'},currentPosition:()=>observation,
    workPort:{activeIntervals:()=>work.map(item=>({...item,endMonoMs:Math.min(item.endMonoMs,clock.nowMonoMs())})),currentActivity:()=>({active,hardDeadlineMonoMs:active?hardDeadline:null})},canFinish:()=>finishable,onFailure:reason=>failures.push(reason)});
  /** @param {number} time @param {import('../src/contracts/kernel.js').Position} position @param {number} [until] */
  function sample(time,position,until=10000) {
    clock.advanceTo(time,{deferCallbacks:true});
    observation={...observation,value:{...position},stateRevision:observation.stateRevision+1,sampledMonoMs:time,coverage:{validFromMonoMs:time,validUntilMonoMs:until,continuityRef:'physical'}};
    const result=watchdog.writePort.recordPosition(observation);clock.flush();return result;
  }
  /** @param {{startMonoMs:number,endMonoMs:number}[]} intervals @param {boolean} working @param {number} [deadline] @param {boolean} [check] */
  function setWork(intervals,working,deadline=0,check=true) {work=intervals;active=working;hardDeadline=deadline;return check?watchdog.writePort.refresh():{valid:true};}
  return {clock,watchdog,context,sample,setWork,failures,get observation(){return observation;},setObservation:/** @param {import('../src/contracts/kernel.js').PositionObservation} value */ value=>{observation=value;},setScope:/** @param {Partial<import('../src/contracts/kernel.js').SessionScope>} value */ value=>{scope={...scope,...value};},allowFinish:()=>{finishable=true;}};
}

test('K11 达到显式阶段阈值即通过，非法坐标和停滞拒绝',()=>{
  for(const [position,passed] of /** @type {[import('../src/contracts/kernel.js').Position,boolean][]} */ ([[{x:1.5,y:0,z:0},false],[{x:0,y:2,z:0},true],[{x:1.2,y:1.2,z:1.2},true],[{x:0,y:0,z:0},false],[{x:NaN,y:0,z:0},false],[{x:Infinity,y:0,z:0},false]])) {
    const f=fixture();assert.equal(f.watchdog.writePort.start(f.context).valid,true);
    assert.equal(f.sample(3000,position).valid,passed);f.watchdog.writePort.dispose();assert.equal(f.clock.pendingCount,0);
  }
});

test('慢速阶段可选择短窗口和小阈值，不受其他阶段参数影响',()=>{
  const slow=fixture({windowMs:500,minimumDisplacementBlocks:0.1});
  const ordinary=fixture({windowMs:500,minimumDisplacementBlocks:1});
  slow.watchdog.writePort.start(slow.context);ordinary.watchdog.writePort.start(ordinary.context);
  assert.equal(slow.sample(500,{x:0.1,y:0,z:0}).valid,true);
  assert.equal(ordinary.sample(500,{x:0.1,y:0,z:0}).valid,false);
  slow.watchdog.writePort.dispose();ordinary.watchdog.writePort.dispose();
});

test('小数毫秒起步的首个进度窗口按同一绝对时刻校验，错过回调也不能补进度',()=>{
  const start=7321.012,deadline=start+1500;
  for(const progress of [0.25,0.249]){
    const f=fixture({windowMs:1500,minimumDisplacementBlocks:0.25});
    f.sample(start,{x:0,y:0,z:0});
    assert.equal(f.watchdog.writePort.start(f.context).valid,true);
    assert.equal(f.sample(start+1000,{x:progress,y:0,z:0}).valid,true);
    assert.equal(f.sample(deadline+0.001,{x:1,y:0,z:0}).valid,progress===0.25);
    assert.deepEqual(f.failures,progress===0.25?[]:['insufficientDisplacement']);
    f.watchdog.writePort.dispose();
  }
});

test('滑动窗口的左端正好换样时，以新样本核对小数毫秒的净位移',()=>{
  const start=7311,next=7361.012;
  for(const progress of [0.5,0.499]){
    const f=fixture({windowMs:1500,minimumDisplacementBlocks:0.25});
    f.sample(start,{x:0,y:0,z:0});
    f.watchdog.writePort.start(f.context);
    assert.equal(f.sample(next,{x:0.25,y:0,z:0}).valid,true);
    assert.equal(f.sample(start+1500,{x:progress,y:0,z:0}).valid,true);
    assert.equal(f.sample(next+1500,{x:progress,y:0,z:0}).valid,progress===0.5);
    assert.deepEqual(f.failures,progress===0.5?[]:['insufficientDisplacement']);
    f.watchdog.writePort.dispose();
  }
});

test('K12 窗口每次滑动，3100相对100立即失败',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);
  f.sample(100,{x:0,y:0,z:0},3000);
  assert.equal(f.sample(3000,{x:2,y:0,z:0},3100).valid,true);
  assert.equal(f.sample(3100,{x:0.5,y:0,z:0}).valid,false);
  assert.deepEqual(f.failures,['insufficientDisplacement']);f.watchdog.writePort.dispose();
});

test('K13 重规划及短输入不建立第二宽限或清除失败',()=>{
  const f=fixture();const first=f.watchdog.writePort.start(f.context);assert.equal(first.valid,true);
  f.clock.advanceTo(2500);f.setScope({executionGeneration:2});const second=f.watchdog.writePort.start(f.context);
  assert.ok('movementRef' in first&&'movementRef' in second);if('movementRef' in first&&'movementRef' in second)assert.equal(first.movementRef,second.movementRef);
  f.clock.advanceTo(3000);assert.equal(f.watchdog.readPort.check().valid,false);assert.equal(f.watchdog.writePort.start(f.context).valid,false);
  const ref=f.watchdog.readPort.getMovementRef();assert.ok(ref);assert.equal(f.watchdog.writePort.finish(ref),false);f.allowFinish();assert.equal(f.watchdog.writePort.finish(ref),true);
  f.watchdog.writePort.dispose();
});

test('K14 实际作业和看门狗分次读取单调时钟时，区间止于本次运动采样',()=>{
  const start=7321.012,clock=new FakeClock(start);
  clock.nowMonoMs=()=>{const now=clock.time;clock.time+=0.001;return now;};
  const controller=new AbortController(),txnRef=Object.freeze({}),evidence=Object.freeze({});
  /** @type {import('../src/contracts/kernel.js').ActionContext} */
  const context={sessionRef:'body',epoch:1,dimensionEpoch:1,executionGeneration:1,contextRef:'ctx',
    operationRef:'op',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['motion','dig']},
    signal:controller.signal,clock,deadlineMonoMs:18000,operationDeadlineMonoMs:18000};
  /** @type {import('../src/contracts/kernel.js').WorkTransaction} */
  const transaction={txnRef,kind:'dig',context,lease:Object.freeze({}),targetRef:'block',targetRevision:1,
    acceptedMonoMs:start,hardDeadlineMonoMs:17000};
  /** @type {ReturnType<typeof createMovementWatchdog>} */ let watchdog;
  let verified=true;
  const work=createWorkActivity({clock,describeTransaction:ref=>ref===txnRef?transaction:null,
    validateTransaction:ref=>ref===txnRef?{valid:true}:{valid:false,reason:'unknownTransaction'},
    verifyActualEvidence:(ref,sample)=>verified&&ref===txnRef&&sample===evidence,
    getMovementRef:()=>watchdog.readPort.getMovementRef(),checkMovement:()=>watchdog.readPort.check()});
  /** @type {string[]} */ const failures=[];
  watchdog=createMovementWatchdog({policy:{windowMs:1500,minimumDisplacementBlocks:0.25},clock,
    getScope:()=>context,validateContext:()=>({valid:true}),workPort:work.readPort,canFinish:()=>true,
    currentPosition:()=>({value:{x:0,y:0,z:0},reason:null,epoch:1,dimensionEpoch:1,stateRevision:1,sampledMonoMs:start,
      coverage:{validFromMonoMs:start,validUntilMonoMs:9000,continuityRef:'physical'}}),
    onFailure:reason=>failures.push(reason)});
  assert.ok(watchdog.writePort.start(context).valid);
  assert.deepEqual(work.writePort.beginActualWork(txnRef,evidence),{accepted:true});
  clock.advanceTo(clock.time+5,{deferCallbacks:true});
  assert.deepEqual(watchdog.readPort.check(),{valid:true});
  clock.advanceTo(start+1501,{deferCallbacks:true});
  assert.deepEqual(watchdog.readPort.check(),{valid:true});
  assert.deepEqual(failures,[]);
  // 核验时证据刚失效，活动在本轮采样之后转入历史，返回的区间仍必须截到采样时刻。
  verified=false;
  assert.deepEqual(watchdog.readPort.check(),{valid:true});
  const ref=watchdog.readPort.getMovementRef();
  assert.ok(ref);
  assert.deepEqual(work.readPort.currentActivity(ref),{active:false,hardDeadlineMonoMs:null});
  work.writePort.dispose();watchdog.writePort.dispose();
  assert.equal(clock.pendingCount,0);
});

test('K14 实际作业只扣真实区间，4000时有效时间3000仍严格拒绝',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);f.sample(1000,{x:0,y:0,z:0},2000);f.setWork([{startMonoMs:1000,endMonoMs:2000}],true,2000);
  f.clock.advanceTo(2000,{deferCallbacks:true});f.setWork([{startMonoMs:1000,endMonoMs:2000}],false,0,false);f.sample(2000,{x:1.5,y:0,z:0},4000);
  assert.equal(f.sample(3999,{x:1.5,y:0,z:0},4000).valid,true);
  assert.equal(f.sample(4000,{x:1.5,y:0,z:0}).valid,false);f.watchdog.writePort.dispose();
});

test('K14 目标在1500失效只扣500毫秒，3500失败',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);f.sample(1000,{x:0,y:0,z:0});f.setWork([{startMonoMs:1000,endMonoMs:1500}],true,1500);
  f.clock.advanceTo(1500,{deferCallbacks:true});f.setWork([{startMonoMs:1000,endMonoMs:1500}],false);f.sample(1500,{x:0,y:0,z:0});
  assert.equal(f.sample(3499,{x:1.5,y:0,z:0}).valid,true);assert.equal(f.sample(3500,{x:1.5,y:0,z:0}).valid,false);f.watchdog.writePort.dispose();
});

test('K15 重复与重叠实际区间按并集扣除，未来时间不构成豁免',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);f.clock.advanceTo(2000,{deferCallbacks:true});
  f.setWork([{startMonoMs:1000,endMonoMs:2000},{startMonoMs:1000,endMonoMs:2000},{startMonoMs:1200,endMonoMs:1700}],false);
  assert.equal(f.sample(3999,{x:1.5,y:0,z:0}).valid,true);assert.equal(f.sample(4000,{x:1.5,y:0,z:0}).valid,false);f.watchdog.writePort.dispose();
});

test('K15 不遵守采样上界的端口哪怕多报 0.001 毫秒也须拒绝',()=>{
  const f=fixture();
  assert.ok(f.watchdog.writePort.start(f.context).valid);
  f.clock.advanceTo(200);
  // 此夹具只按端口自己较晚的时钟读数截断，故意忽略传入的采样时刻。
  f.clock.nowMonoMs=()=>{const now=f.clock.time;f.clock.time+=0.001;return now;};
  const result=f.setWork([{startMonoMs:100,endMonoMs:300}],true,300);
  assert.deepEqual(result,{valid:false,reason:'movementObservationInvalid'});
  assert.deepEqual(f.watchdog.readPort.check(),result);
  assert.deepEqual(f.failures,['movementObservationInvalid']);
  assert.equal(f.clock.pendingCount,0);
  f.watchdog.writePort.dispose();
});

test('K15 已失败周期不能通过开始豁免或新路径恢复',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);f.clock.advanceTo(3000);assert.equal(f.watchdog.readPort.check().valid,false);
  f.setWork([{startMonoMs:3000,endMonoMs:4000}],true,4000);assert.equal(f.watchdog.readPort.check().valid,false);assert.deepEqual(f.failures,['insufficientDisplacement']);f.watchdog.writePort.dispose();
});

test('K16 覆盖缺口、乱序及坐标缺失拒绝，不能用旧位置延伸',()=>{
  const expired=fixture();expired.setObservation({...expired.observation,coverage:{validFromMonoMs:0,validUntilMonoMs:100,continuityRef:'physical'}});expired.watchdog.writePort.start(expired.context);expired.clock.advanceTo(100);assert.deepEqual(expired.failures,['positionCoverageMissing']);expired.watchdog.writePort.dispose();
  const unordered=fixture();unordered.watchdog.writePort.start(unordered.context);unordered.sample(100,{x:1,y:0,z:0});
  assert.equal(unordered.watchdog.writePort.recordPosition({...unordered.observation,sampledMonoMs:99}).valid,false);unordered.watchdog.writePort.dispose();
  const gap=fixture();gap.watchdog.writePort.start(gap.context);gap.sample(100,{x:0,y:0,z:0},200);gap.clock.advanceTo(3000,{deferCallbacks:true});gap.setObservation({...gap.observation,value:null,reason:'unobservable'});assert.equal(gap.watchdog.readPort.check().valid,false);gap.watchdog.writePort.dispose();
});

test('K17 校正跳变和新维度不计为有效位移',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);f.clock.advanceTo(3000,{deferCallbacks:true});
  f.setObservation({...f.observation,value:{x:100,y:0,z:0},stateRevision:2,sampledMonoMs:3000,coverage:{validFromMonoMs:3000,validUntilMonoMs:4000,continuityRef:'corrected'}});
  assert.equal(f.watchdog.readPort.check().valid,false);assert.deepEqual(f.failures,['positionContinuityInterrupted']);f.watchdog.writePort.dispose();
  const dimension=fixture();dimension.watchdog.writePort.start(dimension.context);dimension.setScope({dimensionEpoch:2});assert.equal(dimension.watchdog.readPort.check().valid,false);dimension.watchdog.writePort.dispose();
});

test('作业暂停边界采用结束后最新位置，停留时不自动建立运动周期',()=>{
  const f=fixture();assert.deepEqual(f.watchdog.readPort.check(),{valid:true});assert.equal(f.clock.pendingCount,0);f.watchdog.writePort.start(f.context);
  f.clock.advanceTo(1000,{deferCallbacks:true});f.setWork([{startMonoMs:0,endMonoMs:1000}],true,1000);
  f.clock.advanceTo(1000,{deferCallbacks:true});f.setWork([{startMonoMs:0,endMonoMs:1000}],false);f.sample(1000,{x:10,y:0,z:0});
  assert.equal(f.sample(4000,{x:11.5,y:0,z:0}).valid,false);f.watchdog.writePort.dispose();
});

test('延迟看门狗回调不能被较晚移动或新作业抹掉已失败窗口',()=>{
  const f=fixture();f.watchdog.writePort.start(f.context);
  assert.equal(f.sample(3100,{x:2,y:0,z:0}).valid,false);assert.deepEqual(f.failures,['insufficientDisplacement']);
  f.setWork([{startMonoMs:3100,endMonoMs:4000}],true,4000);assert.equal(f.watchdog.readPort.check().valid,false);f.watchdog.writePort.dispose();
});

test('覆盖到期回调延迟后，新采样不能跨过此前明确缺口',()=>{
  const f=fixture();f.setObservation({...f.observation,coverage:{validFromMonoMs:0,validUntilMonoMs:100,continuityRef:'physical'}});f.watchdog.writePort.start(f.context);
  assert.equal(f.sample(200,{x:2,y:0,z:0}).valid,false);assert.deepEqual(f.failures,['positionCoverageMissing']);f.watchdog.writePort.dispose();
});
