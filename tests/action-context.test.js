import test from 'node:test';
import assert from 'node:assert/strict';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { FakeClock } from './helpers/fakeClock.js';

function fixture() {
  const clock=new FakeClock();
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  let snapshot={sessionRef:'alpha',epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',dimensionRef:'overworld',isolated:false};
  const factory=createContextFactory({sessionRef:'alpha',botRef:'bot',clock,getSnapshot:()=>snapshot,permissions:['move','read'],cleanupTimeoutMs:100,advanceExecution:()=>{snapshot={...snapshot,executionGeneration:snapshot.executionGeneration+1};},settleExecution:async()=>true,isolate:()=>{snapshot={...snapshot,isolated:true};}});
  return {clock,factory,getSnapshot:()=>snapshot,scope:{botRef:'bot',permissions:['move']},setSnapshot:/** @param {Partial<import('../src/contracts/kernel.js').SessionSnapshot>} change */ (change)=>{snapshot={...snapshot,...change};}};
}

test('K01 单调时钟不受墙钟影响，倒退及非有限值拒绝',async()=>{
  let time=10;const clock=createMonotonicClock({readMonoMs:()=>time});
  assert.equal(clock.nowMonoMs(),10);assert.equal(clock.nowMonoMs(),10);
  time=11;assert.equal(clock.nowMonoMs(),11);
  time=9;assert.throws(()=>clock.nowMonoMs(),/倒退/);
  time=Infinity;assert.throws(()=>clock.nowMonoMs(),/无效/);clock.dispose();
  const actual=createMonotonicClock();await actual.waitUntil(actual.nowMonoMs());actual.dispose();
  await assert.rejects(actual.waitUntil(100),{name:'AbortError'});
  const fake=new FakeClock();fake.advanceTo(10);assert.throws(()=>fake.advanceTo(9),/倒退/);
});

test('时钟等待取消及关闭不留下等待资源',async()=>{
  const clock=createMonotonicClock();const controller=new AbortController();
  const cancelled=clock.waitUntil(clock.nowMonoMs()+100000,controller.signal);
  controller.abort();await assert.rejects(cancelled,{name:'AbortError'});
  const pending=clock.waitUntil(clock.nowMonoMs()+100000);clock.dispose();
  await assert.rejects(pending,{name:'AbortError'});clock.dispose();
  const fake=new FakeClock();let count=0;const cancel=fake.scheduleAt(5,()=>count++);cancel();cancel();fake.advanceTo(10);assert.equal(count,0);
});

test('K02 上下文精确期限和延迟回调使用实际时刻',()=>{
  const {clock,factory,scope}=fixture();const root=factory.beginOperation(scope,1000);
  clock.advanceTo(999);assert.deepEqual(factory.validate(root),{valid:true});
  clock.advanceTo(1000,{deferCallbacks:true});assert.deepEqual(factory.validate(root),{valid:false,reason:'expired'});
  clock.advanceTo(1001,{deferCallbacks:true});assert.equal(factory.validate(root).valid,false);
  clock.flush();assert.equal(root.signal.aborted,true);factory.retire(root.operationRef);assert.equal(clock.pendingCount,0);
});

test('K03 子上下文不能延长父期限、伪造权限或跨实例',()=>{
  const a=fixture();const root=a.factory.beginOperation(a.scope,5000);
  a.clock.advanceTo(4000);const child=a.factory.child(root,3000);
  assert.equal(child.deadlineMonoMs,5000);assert.equal(child.operationDeadlineMonoMs,5000);assert.equal(child.operationRef,root.operationRef);
  assert.equal(child.signal,root.signal);assert.ok(Object.isFrozen(child.authorizationScope.permissions));
  assert.throws(()=>a.factory.child(root,100,{botRef:'bot',permissions:['read']}),/权限/);
  assert.equal(a.factory.validate({...root}).valid,false);
  assert.equal(fixture().factory.validate(root).valid,false);
  a.factory.cancel(root.operationRef,'cancel');assert.equal(child.signal.aborted,true);
  a.factory.retire(root.operationRef);
});

test('旧连接、维度与执行代次分别失效，取消收尾期限不延长',()=>{
  for(const field of ['epoch','dimensionEpoch','executionGeneration']) {
    const f=fixture();const root=f.factory.beginOperation(f.scope,1000);
    f.setSnapshot({[field]:2});assert.equal(f.factory.validate(root).valid,false);f.factory.retire(root.operationRef);
  }
  const f=fixture();const root=f.factory.beginOperation(f.scope,1000);
  const cleanup=f.factory.beginCleanup(root.operationRef);f.clock.advanceTo(50);
  assert.equal(f.factory.beginCleanup(root.operationRef),cleanup);assert.equal(cleanup.cleanupDeadlineMonoMs,100);
  assert.equal(f.factory.validateCleanup({...cleanup}).valid,false);
  f.clock.advanceTo(100);assert.equal(f.factory.validateCleanup(cleanup).valid,false);
  f.factory.retire(root.operationRef);assert.equal(f.factory.validate(root).valid,false);
});

test('执行替换在旧事务收敛后签发新代次，保留根期限',async()=>{
  const f=fixture();const root=f.factory.beginOperation(f.scope,1000);f.clock.advanceTo(400);
  const next=await f.factory.replaceExecution(root.operationRef,'replan');
  assert.equal(next.operationRef,root.operationRef);assert.equal(next.deadlineMonoMs,1000);
  assert.equal(next.executionGeneration,2);assert.equal(f.factory.validate(root).valid,false);
  assert.equal(f.factory.validate(next).valid,true);assert.equal(f.clock.pendingCount,1);f.factory.retire(root.operationRef);
});

test('替换清理回调延迟超过本轮期限时隔离，成功返回也不签发上下文',async()=>{
  const clock=new FakeClock();
  /** @type {(value:boolean)=>void} */
  let finish=()=>{};
  const pending=new Promise(/** @param {(value:boolean)=>void} resolve */ resolve=>{finish=resolve;});
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  let snapshot={sessionRef:'late',epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',dimensionRef:'overworld',isolated:false};
  const f=createContextFactory({sessionRef:'late',botRef:'bot',clock,getSnapshot:()=>snapshot,permissions:['move'],cleanupTimeoutMs:20,advanceExecution:()=>{snapshot={...snapshot,executionGeneration:2};},settleExecution:()=>pending,isolate:()=>{snapshot={...snapshot,isolated:true};}});
  const root=f.beginOperation({botRef:'bot',permissions:['move']},1000);
  const replacement=f.replaceExecution(root.operationRef,'late');
  clock.advanceTo(21,{deferCallbacks:true});finish(true);await assert.rejects(replacement,/收敛/);
  assert.equal(snapshot.isolated,true);f.dispose();clock.flush();assert.equal(clock.pendingCount,0);
});

test('取消监听重入清理只取得同一上下文和首次截止',()=>{
  const f=fixture();const root=f.factory.beginOperation(f.scope,1000);
  /** @type {import('../src/contracts/kernel.js').CleanupContext|null} */
  let nested=null;
  root.signal.addEventListener('abort',()=>{f.clock.advanceTo(10);nested=f.factory.beginCleanup(root.operationRef);},{once:true});
  const first=f.factory.beginCleanup(root.operationRef);assert.equal(Object.is(first,nested),true);assert.equal(first.cleanupDeadlineMonoMs,100);
  f.factory.dispose();assert.equal(f.clock.pendingCount,0);
});
