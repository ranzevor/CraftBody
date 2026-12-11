import test from 'node:test';
import assert from 'node:assert/strict';
import {createActionQueue,ActionQueueError} from '../src/scheduler/actionQueue.js';
import {createContextFactory} from '../src/application/actionContext.js';
import {createOperationScope} from '../src/application/operationScope.js';
import {FakeClock} from './helpers/fakeClock.js';
import {createActionResult,settleActionResult} from '../src/contracts/action-result.js';

const flush=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};

test('清理完成后封存目标结果，后续进度更新不能改变终态',async()=>{
 const f=fixture();let moved=0,reads=0;
 const result=await submit(f,'finish',context=>{
  f.operations.register(context,()=>{moved=5;});
  return createActionResult('unknown',{movedCount:0},()=>{reads++;return createActionResult('achieved',{movedCount:moved});});
 }).done;
 assert.equal(result.status,'succeeded');assert.equal(result.outcome,'achieved');assert.deepEqual(result.result,{movedCount:5});
 moved=9;assert.deepEqual(f.queue.get('finish')?.result,{movedCount:5});assert.equal(reads,1);
 await f.queue.dispose();await f.operations.dispose();
});

test('收尾结果读取失败保留原数据，资源释放失败仍隔离',async()=>{
 for(const cleanupFails of [false,true]){
  const f=fixture();let reads=0;
  const explicit=createActionResult('partial',{movedCount:4},()=>{reads++;throw new Error('projection failed');});
  const result=await submit(f,'broken',context=>{
   if(cleanupFails)f.operations.register(context,()=>{throw new Error('release failed');});
   return explicit;
  }).done;
  assert.equal(result.status,cleanupFails?'isolated':'uncertain');assert.equal(result.outcome,'unknown');
  assert.deepEqual(result.result,{movedCount:4});assert.equal(f.queue.acknowledge('broken'),false);
  const cleanup=result.cleanup;assert.ok(cleanup);assert.throws(()=>settleActionResult(explicit,cleanup));assert.equal(reads,1);
  if(cleanupFails)assert.equal(f.queue.inspect().blocked,true);
  await f.queue.dispose();await f.operations.dispose();
 }
});

test('显式目标结果与生命周期分别收敛，普通同名数据保持兼容',async()=>{
 for(const [outcome,status] of /** @type {const} */([['achieved','succeeded'],['partial','failed'],['unmet','failed'],['unknown','uncertain']])){
  const f=fixture();const data={requestedCount:16,movedCount:outcome==='partial'?4:0};
  const result=await submit(f,'target',()=>createActionResult(outcome,data)).done;
  assert.equal(result.status,status);assert.equal(result.outcome,outcome);assert.deepEqual(result.result,data);
  await f.queue.dispose();await f.operations.dispose();
 }
 const f=fixture(),ordinary={outcome:'partial',data:{count:1}};
 const result=await submit(f,'ordinary',()=>ordinary).done;
 assert.equal(result.status,'succeeded');assert.equal(result.outcome,null);assert.deepEqual(result.result,ordinary);
 await f.queue.dispose();await f.operations.dispose();
});

test('取消先到时仍等待执行收尾并保存已确认部分，终态只生成一次',async()=>{
 const f=fixture();let finish=()=>{};
 const job=submit(f,'partial',async()=>{
  await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
  return createActionResult('partial',{requestedCount:16,movedCount:4});
 });
 await flush();f.queue.cancel('partial');await flush();assert.equal(f.events.length,0);
 finish();const result=await job.done;
 assert.equal(result.status,'cancelled');assert.equal(result.outcome,'partial');
 assert.deepEqual(result.result,{requestedCount:16,movedCount:4});assert.equal(f.events.length,1);
 finish();await flush();assert.equal(job.snapshot(),result);assert.equal(f.events.length,1);
 await f.queue.dispose();await f.operations.dispose();
});

test('未知效果和清理失败保留已确认业务数据，禁止把部分结果标成达成',async()=>{
 for(const cleanupFailure of [false,true]){
  const f=fixture('A',!cleanupFailure);
  const job=submit(f,'result',context=>{
   if(cleanupFailure)f.operations.register(context,()=>{throw new Error('release failed');});
   return createActionResult('partial',{requestedCount:16,movedCount:4});
  });
  const result=await job.done;
  assert.equal(result.status,cleanupFailure?'isolated':'uncertain');assert.equal(result.outcome,'unknown');
  assert.deepEqual(result.result,{requestedCount:16,movedCount:4});
  await f.queue.dispose();await f.operations.dispose();
 }
});
/** @param {string} [name] @param {boolean} [unknown] @param {number} [advanceDuringBegin] */
function fixture(name='A',unknown=false,advanceDuringBegin=0){
 const clock=new FakeClock();let isolated=false;
 /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
 let snapshot={sessionRef:name,epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',dimensionRef:'minecraft:overworld',isolated:false};
 const isolate=()=>{isolated=true;snapshot={...snapshot,isolated:true};};
 const contexts=createContextFactory({sessionRef:name,botRef:name,clock,getSnapshot:()=>{if(advanceDuringBegin){const amount=advanceDuringBegin;advanceDuringBegin=0;clock.advanceTo(clock.nowMonoMs()+amount);}return snapshot;},permissions:['motion'],cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate});
 const effects={confirmedChanges:[],unknownEffects:unknown?[{effectRef:Object.freeze({}),description:{kind:/** @type {const} */('motion'),targetRef:null},submission:/** @type {const} */('uncertain')}]:[]};
 const operations=createOperationScope({contexts,clock,settleEffects:()=>effects,isolate});
 /** @type {import('../src/scheduler/actionQueue.js').Snapshot[]} */const events=[];
 /** @type {((snapshot:import('../src/scheduler/actionQueue.js').Snapshot)=>void)|null} */let hook=null;
 const queue=createActionQueue({clock,contexts,operations,maxQueued:3,maxRetained:6,defaultTimeoutMs:1000,isolate,onTerminal:result=>{events.push(result);hook?.(result);}});
 const scope={botRef:name,permissions:['motion']};
 return {queue,clock,contexts,operations,scope,events,
  /** @param {(snapshot:import('../src/scheduler/actionQueue.js').Snapshot)=>void} value */setHook:value=>{hook=value;},get isolated(){return isolated;},
    /** @param {boolean} ready */ setReady:ready=>{snapshot={...snapshot,state:ready?'ready':'idle'};},
  invalidate:()=>{snapshot={...snapshot,dimensionEpoch:2};contexts.invalidateAll('dimensionChange');queue.invalidate('dimensionChange');}};
}
/** @param {ReturnType<typeof fixture>} f @param {string} requestRef @param {(context:import('../src/contracts/kernel.js').ActionContext)=>unknown|Promise<unknown>} execute @param {number} [budgetMs] */
function submit(f,requestRef,execute,budgetMs=1000){return f.queue.enqueue({requestRef,fingerprint:'a'.repeat(64),scope:f.scope,budgetMs,execute});}

test('实际队列FIFO，清理完成后交接；另一Bot不等待本Bot',async()=>{
 const a=fixture(),b=fixture('B');
 /** @type {string[]} */
 const order=[];
 /** @type {()=>void} */let release=()=>{};
 const first=submit(a,'first',async context=>{order.push('first');a.operations.register(context,()=>{order.push('clean');});await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});return {count:1};});
 const second=submit(a,'second',()=>{order.push('second');return true;});
 const other=submit(b,'other',()=>({bot:'B'}));
 await flush();assert.deepEqual(order,['first']);assert.equal((await other.done).status,'succeeded');
 release();assert.equal((await first.done).status,'succeeded');assert.equal((await second.done).status,'succeeded');
 assert.deepEqual(order,['first','clean','second']);assert.equal(a.clock.pendingCount,0);
 await a.queue.dispose();await b.queue.dispose();await a.operations.dispose();await b.operations.dispose();
});
test('排队时间计入父期限；取消等待项不会执行或影响当前项',async()=>{
 const f=fixture();
 const active=submit(f,'active',context=>f.clock.waitUntil(500,context.signal));
 const expired=submit(f,'expired',()=>{throw Error('expired was executed');},10);
 const cancelled=submit(f,'cancelled',()=>{throw Error('cancelled was executed');});
 await flush();assert.equal(f.queue.cancel('cancelled'),true);assert.equal(f.queue.cancel('cancelled'),false);
 f.clock.advanceTo(10);assert.equal((await expired.done).status,'timedOut');assert.equal((await cancelled.done).status,'cancelled');
 f.clock.advanceTo(500);assert.equal((await active.done).status,'succeeded');assert.equal(f.clock.pendingCount,0);
 await f.queue.dispose();await f.operations.dispose();
});
test('执行取消收敛一次，重复请求不重复调用，终态结果不暴露异常',async()=>{
 const f=fixture();let count=0;
 const first=submit(f,'same',async context=>{count++;await f.clock.waitUntil(500,context.signal);});
 const duplicate=submit(f,'same',()=>{count++;});
 assert.equal(first.done,duplicate.done);await flush();f.queue.cancel('same');f.queue.cancel('same');
 const result=await first.done;assert.equal(result.status,'cancelled');assert.equal(count,1);assert.equal(f.events.length,1);
 assert.throws(()=>f.queue.enqueue({requestRef:'same',fingerprint:'b'.repeat(64),scope:f.scope,execute:()=>{}}),error=>error instanceof ActionQueueError&&error.code==='requestConflict');
 assert.equal(f.queue.acknowledge('same'),true);assert.equal(f.clock.pendingCount,0);
 await f.queue.dispose();await f.operations.dispose();
});
test('忽略取消的执行到清理期限隔离，不挂起终态或启动下一项',async()=>{
 const f=fixture();let nextRuns=0;
 const hung=submit(f,'hung',()=>new Promise(()=>{}),10),next=submit(f,'next',()=>{nextRuns++;});
 await flush();f.clock.advanceTo(10);await flush();f.clock.advanceTo(110);await flush();
 assert.equal((await hung.done).status,'isolated');assert.equal((await next.done).status,'cancelled');
 assert.equal(f.isolated,true);assert.equal(nextRuns,0);assert.equal(f.queue.inspect().blocked,true);assert.equal(f.queue.acknowledge('hung'),false);
 assert.equal(f.events.length,2);assert.equal(f.clock.pendingCount,0);await f.queue.dispose();await f.operations.dispose();
});
test('代次失效、晚完成和重复关闭保留一次终态',async()=>{
 const f=fixture();
 const first=submit(f,'first',context=>f.clock.waitUntil(500,context.signal)),second=submit(f,'second',()=>true);
 await flush();f.invalidate();assert.equal((await first.done).status,'cancelled');assert.equal((await second.done).status,'cancelled');
 const close=f.queue.dispose();assert.equal(close,f.queue.dispose());await close;assert.equal(f.events.length,2);assert.equal(f.clock.pendingCount,0);
 await f.operations.dispose();
});
test('未知效果阻止成功和记录释放；重复请求只恢复原结果',async()=>{
 const f=fixture('A',true);let writes=0;
 const first=submit(f,'write',()=>{writes++;return {success:true};});const result=await first.done;
 assert.equal(result.status,'uncertain');assert.equal(result.result,null);assert.equal(result.cleanup?.unknownEffects?.length,1);
 assert.equal(f.queue.acknowledge('write'),false);assert.equal(await submit(f,'write',()=>{writes++;}).done,result);assert.equal(writes,1);
 await f.queue.dispose();await f.operations.dispose();
});
test('组合子动作复用父操作与期限，不再次入队',async()=>{
 const f=fixture();let parentDeadline=0;
 const job=submit(f,'composite',async parent=>{
  parentDeadline=parent.operationDeadlineMonoMs;const child=f.contexts.child(parent,2000);
  assert.equal(child.operationRef,parent.operationRef);assert.equal(child.deadlineMonoMs,parentDeadline);
  assert.equal(f.queue.inspect().pending.length,0);return {value:1};
 },100);
 const result=await job.done;assert.equal(result.status,'succeeded');assert.equal(parentDeadline,100);assert.ok(Object.isFrozen(result.result));
 await f.queue.dispose();await f.operations.dispose();
});

test('拒绝值为null/undefined/0/false/空字符串仍是失败',async()=>{
 for(const reason of [null,undefined,0,false,'']){
  const f=fixture();const result=await submit(f,'falsy',()=>Promise.reject(reason)).done;
  assert.equal(result.status,'failed');assert.equal(result.errorCode,'actionFailed');assert.equal(result.result,null);
  await f.queue.dispose();await f.operations.dispose();
 }
});
test('真实上下文签发耗时不能延长提交时的绝对期限',async()=>{
 const f=fixture('A',false,20);let contextDeadline=0;
 const job=submit(f,'deadline',async context=>{contextDeadline=context.deadlineMonoMs;await f.clock.waitUntil(110,context.signal);return true;},100);
 await flush();f.clock.advanceTo(110);await flush();const result=await job.done;
 assert.equal(result.status,'timedOut');assert.equal(contextDeadline,100);assert.equal(result.deadlineMonoMs,100);
 await f.queue.dispose();await f.operations.dispose();
});

test('动作结果拒绝可变Map/Set/Date和无界字符串',async()=>{
 for(const value of [new Map([['x',1]]),new Set([1]),new Date(0),'x'.repeat(262145)]){
  const f=fixture();const result=await submit(f,'result',()=>value).done;
  assert.equal(result.status,'failed');assert.equal(result.result,null);
  await f.queue.dispose();await f.operations.dispose();
 }
});
test('空授权范围在入队前拒绝，不隔离或污染合法队列',async()=>{
 const f=fixture();assert.throws(()=>f.queue.enqueue({requestRef:'bad',fingerprint:'a'.repeat(64),scope:{botRef:'A',permissions:[]},execute:()=>true}));
 assert.equal(f.queue.inspect().retained,0);assert.equal((await submit(f,'good',()=>true).done).status,'succeeded');
 await f.queue.dispose();await f.operations.dispose();
});
test('签发异常立即终止其余等待项并保持关闭可收敛',async()=>{
 const f=fixture();let first=true;
 const queue=createActionQueue({clock:f.clock,contexts:f.contexts,operations:{...f.operations,begin:(...args)=>{if(first){first=false;throw Error('begin failed');}return f.operations.begin(...args);}},maxQueued:3,maxRetained:6,defaultTimeoutMs:1000,isolate:()=>{}});
 const scope=f.scope,fingerprint='a'.repeat(64);
 const bad=queue.enqueue({requestRef:'bad',fingerprint,scope,execute:()=>true}),next=queue.enqueue({requestRef:'next',fingerprint,scope,execute:()=>true});
 await flush();assert.equal((await bad.done).status,'isolated');assert.equal(next.snapshot().status,'cancelled');
 await queue.dispose();await f.queue.dispose();await f.operations.dispose();
});
test('invalidate只处理当次快照，不吞掉终态回调新提交的任务',async()=>{
 const f=fixture();let retried=false;
 const running=submit(f,'running',context=>f.clock.waitUntil(500,context.signal)),pending=submit(f,'pending',()=>true);
 await flush();f.setHook(result=>{if(result.status==='cancelled'&&!retried){retried=true;submit(f,'retry',()=>true);}});
 f.queue.invalidate('requested');await running.done;await pending.done;await flush();
 assert.equal(f.queue.get('retry')?.status,'succeeded');
 await f.queue.dispose();await f.operations.dispose();
});
test('终态回调重入dispose取得同一个关闭Promise',async()=>{
 const f=fixture();const running=submit(f,'running',context=>f.clock.waitUntil(500,context.signal));
 submit(f,'pending',()=>true);await flush();
 /** @type {ReturnType<typeof f.queue.dispose>|null} */let nested=null;
 f.setHook(()=>{if(nested===null)nested=f.queue.dispose();});const closing=f.queue.dispose();
 await closing;assert.equal(nested,closing);await running.done;assert.equal(f.clock.pendingCount,0);await f.operations.dispose();
});

test('到期回调延迟时实际完成仍按原绝对期限记超时',async()=>{
 const f=fixture();
 /** @type {()=>void} */let release=()=>{};
 const job=submit(f,'late',()=>new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;}),100);
 await flush();f.clock.advanceTo(110,{deferCallbacks:true});release();await flush();
 assert.equal((await job.done).status,'timedOut');assert.equal(f.clock.pendingCount,0);
 await f.queue.dispose();await f.operations.dispose();
});

test('空错误码异常仍失败；取消理由不被迟处理的超时覆盖',async()=>{
 const empty=fixture();const failed=await submit(empty,'empty',()=>{throw new ActionQueueError('','failed');}).done;
 assert.equal(failed.status,'failed');assert.equal(failed.errorCode,'actionFailed');await empty.queue.dispose();await empty.operations.dispose();
 const f=fixture();
 /** @type {()=>void} */let release=()=>{};
 const job=submit(f,'cancel-first',()=>new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;}),100);
 await flush();f.clock.advanceTo(50);f.queue.cancel('cancel-first');f.clock.advanceTo(110);release();await flush();
 assert.equal((await job.done).status,'cancelled');assert.equal(job.snapshot().errorCode,'cancelled');
 await f.queue.dispose();await f.operations.dispose();
});

test('故障广播4096等待项使用有界栈并中止正在运行的实际上下文',async()=>{
 const f=fixture();
 const queue=createActionQueue({clock:f.clock,contexts:f.contexts,operations:f.operations,maxQueued:4096,maxRetained:5000,defaultTimeoutMs:1000,isolate:()=>{}});
 const scope=f.scope,fingerprint='a'.repeat(64);
 const active=queue.enqueue({requestRef:'active',scope,fingerprint,execute:context=>f.clock.waitUntil(500,context.signal)});
 await flush();
 const pending=Array.from({length:4096},(_,index)=>queue.enqueue({requestRef:'pending-'+index,scope,fingerprint,execute:()=>true}));
 f.clock.nowMonoMs=()=>NaN;
 assert.doesNotThrow(()=>queue.cancel('pending-0'));
 await flush();
 assert.equal(active.snapshot().status,'isolated');assert.equal(queue.inspect().pending.length,0);
 const results=await Promise.all(pending.map(value=>value.done));assert.ok(results.every(result=>result.status==='isolated'&&result.finishedMonoMs===null));
 await queue.dispose();await f.queue.dispose();await f.operations.dispose();
});


test('实际上下文签发的预期notReady拒绝不隔离队列，恢复后合法请求可执行',async()=>{
 const f=fixture();f.setReady(false);
 const rejected=await submit(f,'not-ready',()=>{throw Error('不应执行');}).done;
 assert.equal(rejected.status,'failed');assert.equal(rejected.errorCode,'notReady');
 assert.equal(f.isolated,false);assert.equal(f.queue.inspect().blocked,false);
 f.setReady(true);assert.equal((await submit(f,'ready-again',()=>({value:1})).done).status,'succeeded');
 assert.equal(f.clock.pendingCount,0);await f.queue.dispose();await f.operations.dispose();
});
