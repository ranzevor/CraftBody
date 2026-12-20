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
/** @param {string} [name] @param {boolean} [unknown] @param {number} [advanceDuringBegin]
 * @param {object|null} [interaction] @param {Parameters<typeof createActionQueue>[0]['observePortal']} [observePortal] */
function fixture(name='A',unknown=false,advanceDuringBegin=0,interaction=null,observePortal){
 const clock=new FakeClock();let isolated=false;
 /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
 let snapshot={sessionRef:name,epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',dimensionRef:'minecraft:overworld',isolated:false};
 const isolate=()=>{isolated=true;snapshot={...snapshot,isolated:true};};
 const contexts=createContextFactory({sessionRef:name,botRef:name,clock,getSnapshot:()=>{if(advanceDuringBegin){const amount=advanceDuringBegin;advanceDuringBegin=0;clock.advanceTo(clock.nowMonoMs()+amount);}return snapshot;},permissions:interaction?['motion','interact']:['motion'],cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate});
 const effects={confirmedChanges:interaction?[{effectRef:interaction,description:{kind:/** @type {const} */('interact'),targetRef:'bed'},
  change:{objectRef:'bed',stateRevision:3}}]:[],unknownEffects:unknown?[{effectRef:Object.freeze({}),description:{kind:/** @type {const} */('motion'),targetRef:null},submission:/** @type {const} */('uncertain')}]:[]};
 const operations=createOperationScope({contexts,clock,settleEffects:()=>effects,isolate});
 /** @type {import('../src/scheduler/actionQueue.js').Snapshot[]} */const events=[];
 /** @type {((snapshot:import('../src/scheduler/actionQueue.js').Snapshot)=>void)|null} */let hook=null;
 const queue=createActionQueue({clock,contexts,operations,observePortal,maxQueued:3,maxRetained:6,defaultTimeoutMs:1000,isolate,onTerminal:result=>{events.push(result);hook?.(result);}});
 const scope={botRef:name,permissions:interaction?['motion','interact']:['motion']};
 return {queue,clock,contexts,operations,scope,events,
  /** @param {(snapshot:import('../src/scheduler/actionQueue.js').Snapshot)=>void} value */setHook:value=>{hook=value;},get isolated(){return isolated;},
    /** @param {boolean} ready */ setReady:ready=>{snapshot={...snapshot,state:ready?'ready':'idle'};},
  invalidate:()=>{snapshot={...snapshot,dimensionEpoch:2};contexts.invalidateAll('dimensionChange');queue.invalidate('dimensionChange');}};
}
/** @param {ReturnType<typeof fixture>} f @param {string} requestRef @param {(context:import('../src/contracts/kernel.js').ActionContext)=>unknown|Promise<unknown>} execute @param {number} [budgetMs] */
function submit(f,requestRef,execute,budgetMs=1000){return f.queue.enqueue({requestRef,fingerprint:'a'.repeat(64),scope:f.scope,budgetMs,execute});}

test('传送门只交接本次已进入的请求，收回所有控制后凭新维度首次校正观察出口',async()=>{
 for(const phase of ['ok','expired','replaced','respawn','cancelled','second','unissued','wrongContext','wrongResult','unknown']){
  let arrived=false,released=false,starts=0,polls=0;
  const entered=createActionResult('partial',{arrived:false});
  const f=fixture('A',phase==='unknown',0,null,context=>({
    context:phase==='wrongContext'?{...context}:context,listen:()=>()=>{},commit:()=>true,
    entered:phase==='unissued'?{...entered}:entered,arrival:()=>{arrived=true;return true;},
    poll(){
     assert.ok(context.signal.aborted);assert.ok(released);polls++;
     assert.equal(f.contexts.validate(context).valid,false);
     return arrived?createActionResult('achieved',{arrived:true}):null;
    }
  }));
  const job=submit(f,'gate',context=>{
   starts++;f.operations.register(context,()=>{released=true;});
   const reason=phase==='respawn'?'respawn':'dimensionChange';
   f.queue.invalidate(reason);f.contexts.invalidateAll(reason);
   return phase==='wrongResult'?createActionResult('partial',{arrived:false}):entered;
  },500);
  const old=submit(f,'queued',()=>assert.fail('旧维度的等待项不能执行'));
  await flush();assert.equal((await old.done).status,'cancelled');assert.ok(released);
  if(['ok','expired','replaced','cancelled','second'].includes(phase)){
   assert.equal(job.snapshot().status,'running');assert.ok(polls>0);
   if(phase==='cancelled')f.queue.cancel('gate');
   else if(phase==='replaced')f.queue.invalidate('executionReplaced');
   else if(phase!=='expired'){
    f.queue.invalidate('positionCorrection');
    if(phase==='second')f.queue.invalidate('positionCorrection');
   }
   f.clock.advanceTo(phase==='expired'?500:50);await flush();
  }
  const result=await job.done;
  assert.equal(result.outcome==='achieved',phase==='ok',phase);assert.equal(starts,1);
  assert.equal(f.events.filter(entry=>entry.requestRef==='gate').length,1);
  if(phase==='expired')assert.equal(result.status,'timedOut');
  if(phase==='unknown')assert.equal(result.outcome,'unknown');
  await f.queue.dispose();await f.operations.dispose();
 }
});

test('出口已就绪时唤醒最后一轮观察，跨过原期限的候选不登记也不改变已收尾数据',async()=>{
 for(const phase of ['ready','late','cancel']){
  let commit=0,ready=false,listening=0,wake=()=>{};
  const entered=createActionResult('partial',{arrived:false});
  const f=fixture('A',false,0,null,context=>({
   context,entered,arrival:()=>true,
   listen:(/** @type {()=>void} */ notify)=>{listening++;wake=notify;return ()=>{listening--;};},
   poll(){
    if(!ready)return null;
    if(phase==='late')f.clock.advanceTo(500);
    return createActionResult('achieved',{arrived:true});
   },
   commit:()=>{commit++;return true;}
  }));
  const job=submit(f,'passage',()=>{
   f.queue.invalidate('dimensionChange');f.contexts.invalidateAll('dimensionChange');
   return entered;
  },500);
  await flush();f.clock.advanceTo(490);await flush();
  assert.equal(listening,1);
  f.queue.invalidate('positionCorrection');ready=true;
  if(phase==='cancel')f.queue.cancel('passage');
  wake();await flush();
  assert.equal(listening,0);
  assert.equal(commit,phase==='ready'?1:0);
  const result=await job.done;
  assert.equal(result.status,phase==='ready'?'succeeded':phase==='late'?'timedOut':'cancelled');
  assert.deepEqual(result.result,{arrived:phase==='ready'});assert.equal(f.clock.pendingCount,0);
  await f.queue.dispose();await f.operations.dispose();
 }
});

test('预期位置校正后撤销原控制，只有本操作已确认的交互可在原期限内继续观察',async()=>{
 const effect=Object.freeze({}),f=fixture('A',false,0,effect);
 let daylight=false,polls=0,starts=0,released=false;
 const original=submit(f,'rest',context=>{
  starts++;
  f.operations.register(context,()=>{released=true;});
  f.queue.invalidate('positionCorrection',{context,effect,poll:initial=>{
   assert.ok(released);assert.ok(context.signal.aborted);assert.equal(f.contexts.validate(context).valid,false);
   assert.equal(initial.outcome,'partial');polls++;
   return daylight?createActionResult('achieved',{slept:true,day:true}):null;
  }});
  f.contexts.invalidateAll('positionCorrection');
  return createActionResult('partial',{slept:true,day:false});
 },500);
 const old=submit(f,'old',()=>assert.fail('旧的等待项必须撤销'));
 await flush();assert.equal((await old.done).status,'cancelled');
 assert.equal(original.snapshot().status,'running');assert.ok(polls>0);
 const repeat=submit(f,'rest',()=>assert.fail('不应重新执行'));
 const next=submit(f,'next',()=>{starts++;});
 assert.equal(next.snapshot().status,'queued');
 f.clock.advanceTo(150);await flush();assert.equal(starts,1);
 daylight=true;f.clock.advanceTo(200);await flush();
 const terminal=await original.done;
 assert.equal(terminal.status,'succeeded');assert.equal(terminal.deadlineMonoMs,500);
 assert.deepEqual(terminal.result,{slept:true,day:true});
 assert.equal(await repeat.done,terminal);assert.equal((await next.done).status,'succeeded');
 assert.equal(f.events.filter(row=>row.requestRef==='rest').length,1);assert.equal(starts,2);
 await f.queue.dispose();assert.equal(f.clock.pendingCount,0);
});

test('校正交接只签发一次只读观察信号，收尾中的中断、再次校正和关闭及时撤销',async()=>{
 for(const mode of ['interrupt','correction','dispose','throw']){
  const effect=Object.freeze({}),f=fixture('A',false,0,effect);
  /** @type {AbortSignal[]} */const signals=[];
  let release=()=>{};
  const job=submit(f,'mount',async context=>{
   const plan={context,effect,onHandoff:(/** @type {AbortSignal} */ signal)=>{
    signals.push(signal);
    if(mode==='throw')throw new Error('无法接管');
   },poll:()=>null};
   f.queue.invalidate('positionCorrection',plan);
   f.contexts.invalidateAll('positionCorrection');
   await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});
   return createActionResult('unknown',{mounted:null});
  },200);
  await flush();assert.equal(signals.length,1);
  if(mode!=='throw')assert.equal(signals[0].aborted,false);
  if(mode==='interrupt')assert.ok(f.queue.cancel('mount'));
  if(mode==='correction')f.queue.invalidate('positionCorrection');
  if(mode==='dispose')void f.queue.dispose();
  assert.equal(signals[0].aborted,true,mode);
  release();assert.equal((await job.done).status,'cancelled');
  await f.queue.dispose();assert.equal(f.clock.pendingCount,0);
 }
});

test('观察阶段中断、到期、第二次校正和不相符的交互都不把已入睡当白天',async()=>{
 for(const mode of ['cancel','deadline','correction','other','unknown','dispose']){
  const effect=Object.freeze({}),f=fixture('A',mode==='unknown',0,effect);
  let polls=0;
  const job=submit(f,'rest',context=>{
   f.queue.invalidate('positionCorrection',{context,effect:mode==='other'?{}:effect,poll:()=>{polls++;return null;}});
   f.contexts.invalidateAll('positionCorrection');
   return createActionResult('partial',{slept:true,day:false});
  },200);
  await flush();
  if(mode==='deadline')f.clock.advanceTo(200);
  if(mode==='cancel')assert.ok(f.queue.cancel('rest'));
  if(mode==='correction')f.queue.invalidate('positionCorrection');
  if(mode==='dispose')void f.queue.dispose();
  await flush();const result=await job.done;
  assert.equal(result.status,mode==='deadline'?'timedOut':mode==='unknown'?'uncertain':'cancelled',mode);
  assert.equal(result.outcome,mode==='unknown'?'unknown':'partial');
  assert.deepEqual(result.result,{slept:true,day:false});
  assert.equal(polls===0,mode==='unknown'||mode==='other',mode);
  assert.equal(f.isolated,false);await f.queue.dispose();assert.equal(f.clock.pendingCount,0);
 }
});

test('同床睡姿坐标回显不占离床校正，重复、乱序和无关位移仍中断只读观察',async()=>{
 for(const phase of ['normal','echo','repeated','extra','reversed','foreign']){
  const effect=Object.freeze({}),f=fixture('A',false,0,effect);
  let correction='',day=false,exits=0,starts=0;
  const job=submit(f,'night',context=>{
   starts++;
   f.queue.invalidate('positionCorrection',{context,effect,sameBed:()=>correction==='echo',
    leavingBed:()=>{exits++;return correction==='exit';},poll:()=>{
      assert.equal(f.contexts.validate(context).valid,false);
      return day?createActionResult('achieved',{slept:true,awake:true,daylight:true}):null;
    }});
   f.contexts.invalidateAll('positionCorrection');
   return createActionResult('partial',{slept:true,awake:false,daylight:false});
  },500);
  await flush();
  const sequence=phase==='normal'?['exit']:phase==='echo'?['echo','exit']:phase==='repeated'?['echo','echo']:
    phase==='extra'?['echo','exit','exit']:phase==='reversed'?['exit','echo']:['foreign'];
  for(const step of sequence){
   correction=step;f.queue.invalidate('positionCorrection');await flush();
  }
  const valid=phase==='normal'||phase==='echo';
  if(valid){assert.equal(job.snapshot().status,'running',phase);assert.equal(exits,1);}
  day=true;f.clock.advanceTo(100);await flush();
  const result=await job.done;
  assert.equal(result.status,valid?'succeeded':'cancelled',phase);assert.equal(starts,1);
  assert.equal(result.deadlineMonoMs,500);assert.equal(result.outcome,valid?'achieved':'partial');
  await f.queue.dispose();assert.equal(f.clock.pendingCount,0);
 }
});

test('观察收到部分变化后到期或中断，终态沿用最近一次已签发的观察',async()=>{
 for(const cancel of [true,false]){
  const effect=Object.freeze({}),f=fixture('A',false,0,effect);let polls=0;
  const job=submit(f,'sleep',context=>{
   f.queue.invalidate('positionCorrection',{context,effect,leavingBed:()=>true,poll:()=>{
    polls++;return {pending:createActionResult('partial',{slept:true,awake:true,daylight:null})};
   }});
   f.contexts.invalidateAll('positionCorrection');
   return createActionResult('partial',{slept:true,awake:false,daylight:null});
  },200);
  await flush();assert.equal(polls,1);
  f.queue.invalidate('positionCorrection');assert.equal(job.snapshot().stopRequested,false);
  if(cancel)f.queue.invalidate('positionCorrection');
  else f.clock.advanceTo(200);
  const result=await job.done;
  assert.equal(result.status,cancel?'cancelled':'timedOut');
  assert.equal(polls,1);
  assert.deepEqual(result.result,{slept:true,awake:true,daylight:null});
  await f.queue.dispose();assert.equal(f.clock.pendingCount,0);
 }
});

test('替换必须绑定进行中的原请求和执行代次，计时器安装时换代或撤销授权不会误停其他行为',async()=>{
 for(const issue of ['request','operation','bot','permissions','revoked','reentrant','expiry']){
  const f=fixture();
  let starts=0;
  const first=submit(f,'running',async ctx=>{
   await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
   return createActionResult('partial',{moved:true});
  });
  await flush();
  const operationRef=first.snapshot().operationRef;assert.ok(operationRef);
  const replace={requestRef:issue==='request'?'wrong':'running',operationRef:issue==='operation'?'old':operationRef,
   permitted:()=>issue!=='revoked'};
  const original=f.clock.scheduleAt.bind(f.clock);
  f.clock.scheduleAt=(deadline,callback)=>{
   const cancel=original(deadline,callback);
   if(issue==='reentrant')f.queue.cancel('running');
   if(issue==='expiry')f.clock.advanceTo(deadline,{deferCallbacks:true});
   return cancel;
  };
  const next=()=>f.queue.enqueue({requestRef:'new',fingerprint:'c'.repeat(64),
   scope:issue==='bot'?{...f.scope,botRef:'B'}:issue==='permissions'?{...f.scope,permissions:['hand']}:f.scope,
   replace,budgetMs:100,execute:()=>{starts++;}});
  if(['request','operation','bot','permissions'].includes(issue))
   assert.throws(next,{code:'operationNotRunning',admission:'rejected'});
  else{
   const final=await next().done;
   assert.equal(final.startedMonoMs,null);assert.equal(final.status,issue==='expiry'?'timedOut':'cancelled');
  }
  f.clock.scheduleAt=original;
  assert.equal(starts,0);assert.equal(first.snapshot().stopRequested,issue==='reentrant',issue);
  if(issue!=='reentrant')assert.ok(f.queue.cancel('running'));
  assert.equal((await first.done).errorCode,'cancelled');
  await f.queue.dispose();assert.equal(f.clock.pendingCount,0);
 }
});

test('替换在采时回调内被撤销，只取消新请求，原行为不受影响',async()=>{
 const f=fixture();let permitted=true,armed=false;
 const first=submit(f,'active',ctx=>new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true})));
 await flush();const operationRef=first.snapshot().operationRef;assert.ok(operationRef);
 const schedule=f.clock.scheduleAt.bind(f.clock),now=f.clock.nowMonoMs.bind(f.clock);
 f.clock.scheduleAt=(deadline,callback)=>{const cancel=schedule(deadline,callback);armed=true;return cancel;};
 f.clock.nowMonoMs=()=>{if(armed)permitted=false;return now();};
 const waiting=f.queue.enqueue({requestRef:'new',fingerprint:'e'.repeat(64),scope:f.scope,
   replace:{requestRef:'active',operationRef,permitted:()=>permitted},execute:()=>assert.fail('撤销后不应执行')});
 f.clock.scheduleAt=schedule;f.clock.nowMonoMs=now;
 assert.equal(permitted,false);assert.equal(first.snapshot().stopRequested,false);
 assert.equal((await waiting.done).status,'cancelled');
 assert.equal(f.queue.cancel('active'),true);await f.queue.dispose();
});

test('原行为效果不确定时替换请求不能发出，失败的资源收尾仍隔离整队',async()=>{
 for(const unknown of [true,false]){
  const f=fixture('A',unknown);let starts=0;
  const first=submit(f,'running',async ctx=>{
   if(!unknown)f.operations.register(ctx,()=>{throw new Error('释放失败');});
   await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
   return createActionResult('partial',{moved:true});
  });
  await flush();const operationRef=first.snapshot().operationRef;assert.ok(operationRef);
  const next=f.queue.enqueue({requestRef:'new',fingerprint:'a'.repeat(64),scope:f.scope,
   replace:{requestRef:'running',operationRef,permitted:()=>true},execute:()=>{starts++;}});
  const prior=await first.done,final=await next.done;
  assert.equal(prior.outcome,'unknown');assert.equal(prior.status,unknown?'cancelled':'isolated');
  assert.equal(final.status,'cancelled');assert.equal(final.startedMonoMs,null);assert.equal(starts,0);
  assert.equal(final.errorCode,unknown?'replacementUnconfirmed':'isolated');
  assert.equal(f.events.length,2);await f.queue.dispose();
 }
});

test('替换保留入队时的绝对期限，原行为仍在收尾时新请求可以独立到期',async()=>{
 const f=fixture();let starts=0;
 /** @type {()=>void} */let release=()=>{};
 const barrier=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});
 const first=submit(f,'running',async ctx=>{
  await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
  await barrier;
 });
 await flush();const operationRef=first.snapshot().operationRef;assert.ok(operationRef);
 const next=f.queue.enqueue({requestRef:'new',fingerprint:'b'.repeat(64),scope:f.scope,budgetMs:40,
  replace:{requestRef:'running',operationRef,permitted:()=>true},execute:()=>{starts++;}});
 await flush();assert.equal(first.snapshot().status,'settling');f.clock.advanceTo(40);
 assert.equal((await next.done).status,'timedOut');release();
 assert.equal((await first.done).errorCode,'replaced');assert.equal(starts,0);
 assert.equal(f.events.length,2);assert.equal(f.isolated,false);await f.queue.dispose();
});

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
