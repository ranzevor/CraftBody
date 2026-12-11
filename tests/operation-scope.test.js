import test from 'node:test';
import assert from 'node:assert/strict';
import {createContextFactory} from '../src/application/actionContext.js';
import {createOperationScope} from '../src/application/operationScope.js';
import {FakeClock} from './helpers/fakeClock.js';

function fixture() {
  const clock=new FakeClock();let isolated=false;
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const snapshot={sessionRef:'operation',epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',dimensionRef:'overworld',isolated:false};
  const contexts=createContextFactory({sessionRef:'operation',botRef:'bot',clock,getSnapshot:()=>({...snapshot,isolated}),permissions:['dig','place','motion'],cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>{isolated=true;}});
  const effects=Object.freeze({confirmedChanges:Object.freeze([{effectRef:Object.freeze({}),description:{kind:/** @type {const} */('dig'),targetRef:'changed-block'},change:{objectRef:'changed-block',stateRevision:2}}]),unknownEffects:Object.freeze([{effectRef:Object.freeze({}),description:{kind:/** @type {const} */('place'),targetRef:'unconfirmed-placement'},submission:/** @type {const} */('accepted')}])});
  const operations=createOperationScope({contexts,clock,settleEffects:()=>effects,isolate:()=>{isolated=true;}});
  const scope={botRef:'bot',permissions:['dig','place','motion']};
  return {clock,contexts,operations,scope,effects,get isolated(){return isolated;}};
}

const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};

test('根操作及子上下文共用资源归属，LIFO清理与原期限保持',async()=>{
  const f=fixture();const root=f.operations.begin(f.scope,1000);const child=f.contexts.child(root,500);
  /** @type {string[]} */
  const calls=[];
  f.operations.register(root,cleanup=>{calls.push('root');assert.equal(cleanup.operationRef,root.operationRef);});
  f.operations.register(child,cleanup=>{calls.push('child');assert.equal(cleanup.cleanupDeadlineMonoMs,100);});
  const result=await f.operations.settle(root);assert.deepEqual(calls,['child','root']);assert.equal(result.status,'settled');assert.equal(root.signal.aborted,true);
  assert.deepEqual(result.confirmedChanges,f.effects.confirmedChanges);assert.deepEqual(result.unknownEffects,f.effects.unknownEffects);assert.ok(result.confirmedChanges);assert.equal(result.confirmedChanges[0].effectRef,f.effects.confirmedChanges[0].effectRef);assert.equal(f.clock.pendingCount,0);
  await f.operations.dispose();
});

test('重入取消、重复settle和dispose保持同一Promise及结果',async()=>{
  const f=fixture();const root=f.operations.begin(f.scope,1000);let closes=0;
  /** @type {ReturnType<typeof f.operations.settle>|null} */
  let nested=null;root.signal.addEventListener('abort',()=>{nested=f.operations.settle(root);},{once:true});
  f.operations.register(root,()=>{closes++;});const p=f.operations.settle(root);assert.equal(Object.is(nested,p),true);assert.equal(f.operations.settle(root),p);
  const result=await p;assert.equal(await f.operations.settle(root),result);assert.equal(closes,1);assert.ok(Object.isFrozen(result));
  const d=f.operations.dispose();assert.equal(d,f.operations.dispose());await d;
});

test('根动作到期自主停止并收尾，精确动作期限不能发起新资源',async()=>{
  const f=fixture();const root=f.operations.begin(f.scope,1000);let closed=0;f.operations.register(root,()=>{closed++;});
  f.clock.advanceTo(1000);await flush();const result=await f.operations.settle(root);assert.equal(result.status,'settled');assert.equal(closed,1);
  assert.throws(()=>f.operations.register(root,()=>{}),/不能登记/);assert.equal(f.clock.pendingCount,0);await f.operations.dispose();
});

test('K18 清理挂起至首次截止隔离，部分变化与未知效果仍保留',async()=>{
  const f=fixture();const root=f.operations.begin(f.scope,1000);f.operations.register(root,()=>new Promise(()=>{}));
  const p=f.operations.settle(root);f.clock.advanceTo(50);assert.equal(f.operations.settle(root),p);f.clock.advanceTo(100);const result=await p;
  assert.equal(result.status,'timeout');assert.equal(f.isolated,true);assert.ok(result.confirmedChanges);assert.ok(result.unknownEffects);assert.equal(result.confirmedChanges.length,1);assert.equal(result.unknownEffects.length,1);
  assert.equal(f.contexts.validate(root).valid,false);assert.equal(f.clock.pendingCount,0);await f.operations.dispose();
});

test('清理失败仍继续其他关闭器，原始异常不进入收尾结果',async()=>{
  const f=fixture();const root=f.operations.begin(f.scope,1000);let closed=0;
  f.operations.register(root,()=>{closed++;});f.operations.register(root,()=>{throw new Error('秘密诊断');});
  const result=await f.operations.settle(root);assert.equal(closed,1);assert.equal(result.status,'isolated');assert.equal(f.isolated,true);assert.equal(JSON.stringify(result).includes('秘密诊断'),false);await f.operations.dispose();
});

test('两个操作资源按root隔离，伪造root和过期child不能清理或新增',async()=>{
  const f=fixture();const a=f.operations.begin(f.scope,1000);const b=f.operations.begin(f.scope,1000);let ac=0;let bc=0;
  f.operations.register(a,()=>{ac++;});f.operations.register(b,()=>{bc++;});
  assert.throws(()=>f.operations.settle({...a}),/未签发/);const child=f.contexts.child(a,1);f.clock.advanceTo(1);assert.throws(()=>f.operations.register(child,()=>{}),/不能登记/);
  await f.operations.settle(a);assert.equal(ac,1);assert.equal(bc,0);await f.operations.dispose();assert.equal(bc,1);assert.equal(f.clock.pendingCount,0);
});

test('效果终态复制业务事实并冻结，后来的原数据修改不能改变结果',async()=>{
  const f=fixture();const root=f.operations.begin(f.scope,1000);const result=await f.operations.settle(root);
  assert.ok(result.confirmedChanges);assert.ok(Object.isFrozen(result.confirmedChanges));assert.ok(Object.isFrozen(result.confirmedChanges[0].change));
  f.effects.confirmedChanges[0].change.stateRevision=99;assert.equal(result.confirmedChanges[0].change.stateRevision,2);await f.operations.dispose();
});

test('效果读取或投影失败仍准确结束清理并隔离，不悬挂或伪装空效果',async()=>{
  const f=fixture();let isolated=false;
  const operations=createOperationScope({contexts:f.contexts,clock:f.clock,settleEffects:()=>/** @type {import('../src/application/operationScope.js').EffectSummary} */(/** @type {unknown} */({get confirmedChanges(){throw new Error('getter');},unknownEffects:[]})),isolate:()=>{isolated=true;}});
  const root=operations.begin(f.scope,1000);const result=await operations.settle(root);
  assert.equal(result.status,'isolated');assert.equal(result.confirmedChanges,null);assert.equal(result.unknownEffects,null);assert.equal(isolated,true);assert.equal(result.issues[0].code,'effectSettlementFailed');assert.equal(f.clock.pendingCount,0);await operations.dispose();
});

test('真实上下文退役故障的终态issue不可被调用方改写',async()=>{
 const f=fixture();
 const operations=createOperationScope({contexts:{...f.contexts,retire:ref=>{f.contexts.retire(ref);throw Error('retire failed');}},clock:f.clock,settleEffects:()=>({confirmedChanges:[],unknownEffects:[]}),isolate:()=>{}});
 const root=operations.begin(f.scope,1000),result=await operations.settle(root);
 assert.equal(result.status,'isolated');const issue=result.issues.at(-1);assert.ok(issue);assert.equal(issue.code,'contextReleaseFailed');
 assert.throws(()=>{/** @type {any} */(issue).code='changed';},TypeError);await operations.dispose();
});
