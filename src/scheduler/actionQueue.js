import { ActionQueueError } from '../contracts/player-queue.js';
import { ActionAdmissionError } from '../contracts/operation.js';
import {randomUUID} from 'node:crypto';
import {snapshotBoundedJson} from '../contracts/bounded-json.js';
import {readActionResult,settleActionResult} from '../contracts/action-result.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../contracts/kernel.js').AuthorizationScope} AuthorizationScope */
/** @typedef {import('../contracts/operation.js').OperationCleanupResult} Cleanup */
/** @typedef {'queued'|'running'|'settling'|'succeeded'|'failed'|'cancelled'|'timedOut'|'uncertain'|'isolated'} Status */
/** @typedef {Readonly<{requestRef:string,operationRef:string|null,status:Status,outcome:import('../contracts/action-result.js').ActionOutcome|null,stopRequested:boolean,submittedMonoMs:number,deadlineMonoMs:number,startedMonoMs:number|null,finishedMonoMs:number|null,result:unknown,errorCode:string|null,cleanup:Cleanup|null}>} Snapshot */
/** @typedef {import('../contracts/action-result.js').ActionResult} ActionResult */
/** 由本次已发送的交互申请，旧作用域收尾后只能读取新事实。没有新控制权。
 * @typedef {Readonly<{context:ActionContext,effect:object,pearl?:Readonly<{targetRef:string,close:()=>void,listen:(notify:()=>void)=>()=>void,commit:(result:ActionResult)=>boolean}>,onHandoff?:(signal:AbortSignal)=>void,sameBed?:()=>boolean,leavingBed?:()=>boolean,poll:(initial:ActionResult)=>ActionResult|Readonly<{pending:ActionResult}>|null}>} PositionObservation */
/** 跨维度同步只保留已经到达门内的原请求。新世界的第一次绝对校正只能用来确认出口。
 * @typedef {Readonly<{context:ActionContext,entered:ActionResult,arrival:()=>boolean,poll:()=>ActionResult|null,
 * listen:(wake:()=>void)=>()=>void,commit:(candidate:ActionResult)=>boolean}>} PortalObservation */
/** @typedef {import('../contracts/player-queue.js').Replacement} Replacement */
/** @typedef {{requestRef:string,fingerprint:string,scope:AuthorizationScope,replaces?:Job,observation?:{plan:PositionObservation|PortalObservation,reason:'positionCorrection'|'dimensionChange',controller:AbortController,exitSeen:boolean,bedSeen:boolean},execute:((context:ActionContext)=>unknown|Promise<unknown>)|null,context:ActionContext|null,eventSession:Readonly<{sessionRef:string,epoch:number}>|null,snapshot:Snapshot,done:Promise<Snapshot>,resolve:(result:Snapshot)=>void,cancelTimer:()=>void,stopReason:string|null,terminal:boolean,installing:boolean,proposed:Readonly<{status:Status,result:unknown,errorCode:string|null,cleanup:Cleanup|null,outcome:import('../contracts/action-result.js').ActionOutcome|null}>|null}} Job */

export { ActionQueueError };
/** 每Bot串行执行；清理完成前不移交下一任务。未知效果保留在终态中，重复请求不再次执行。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,contexts:import('../contracts/operation.js').ContextValidationPort,operations:import('../contracts/operation.js').OperationScopePort,maxQueued:number,maxRetained:number,defaultTimeoutMs:number,observePortal?:(context:ActionContext)=>PortalObservation|null,onTerminal?:(snapshot:Snapshot)=>unknown,isolate:(reason:string)=>unknown}} options */
export function createActionQueue({clock,contexts,operations,maxQueued,maxRetained,defaultTimeoutMs,observePortal,onTerminal=()=>{},isolate}){
 if(!Number.isInteger(maxQueued)||maxQueued<1||!Number.isInteger(maxRetained)||maxRetained<maxQueued+1||!Number.isFinite(defaultTimeoutMs)||defaultTimeoutMs<=0)throw new TypeError('队列容量或默认期限无效。');
 /** @type {Map<string,Job>} */const jobs=new Map();
 /** @type {Job[]} */const pending=[];
 /** @type {Set<()=>void>} */const timers=new Set();
 /** @type {Job|null} */let active=null;
 /** @type {Set<(event:import('../contracts/player-queue.js').PlayerQueueEvent)=>unknown>} */const eventListeners=new Set();
 let eventSequence=0,dispatchingEvents=false;
 /** @type {import('../contracts/player-queue.js').PlayerQueueEvent[]} */const pendingEvents=[];
 /** @param {'ACTION_STARTED'|'ACTION_SETTLED'} type @param {Snapshot} snapshot @param {Job['eventSession']} session */
 function emit(type,snapshot,session){
  pendingEvents.push(Object.freeze({schemaVersion:1,sequence:++eventSequence,type,snapshot,session}));
  if(dispatchingEvents)return;dispatchingEvents=true;
  try{while(pendingEvents.length){const event=/** @type {import('../contracts/player-queue.js').PlayerQueueEvent} */(pendingEvents.shift());
   for(const listener of [...eventListeners])try{Promise.resolve(listener(event)).catch(()=>{});}catch{}
  }}finally{dispatchingEvents=false;}
 }
 /** @param {(event:import('../contracts/player-queue.js').PlayerQueueEvent)=>unknown} listener */
 function subscribeEvents(listener){
  if(disposed||typeof listener!=='function'||eventListeners.size>=256)throw new TypeError('动作事件订阅不可用。');
  eventListeners.add(listener);return ()=>{eventListeners.delete(listener);};
 }
 let revision=0n;
 let disposed=false,blocked=false,lastNow=-Infinity,scheduled=false,clockFailed=false,faultHandled=false;
 /** @type {string|null} */let faultReason=null;
 /** @type {Promise<readonly Snapshot[]>|null} */let disposing=null;
 function now(){
  if(clockFailed)throw new ActionQueueError('invalidClock','队列时钟已失效。');
  const value=clock.nowMonoMs();
  if(!Number.isFinite(value)||value<0||value<lastNow)throw new ActionQueueError('invalidClock','队列需要有效且不倒退的单调时钟。');
  lastNow=value;return value;
 }
 /** @param {Job} job @param {Partial<Snapshot>} change */
 function update(job,change){revision++;job.snapshot=Object.freeze({...job.snapshot,...change});return job.snapshot;}
 /** @param {Job} job @param {Status} status @param {unknown} result @param {string|null} errorCode @param {Cleanup|null} cleanup @param {import('../contracts/action-result.js').ActionOutcome|null} [outcome] */
 function finish(job,status,result,errorCode,cleanup,outcome=null){
  if(job.terminal)return job.snapshot;
  if(job.installing){job.proposed??=Object.freeze({status,result,errorCode,cleanup,outcome});return job.snapshot;}
  job.terminal=true;
  let timerFailed=false;try{job.cancelTimer();}catch{timerFailed=true;}
  const plan=job.observation?.plan;
  if(plan&&'pearl' in plan)plan.pearl?.close();
  job.cancelTimer=()=>{};job.execute=null;job.context=null;delete job.observation;delete job.replaces;
  let finishedMonoMs=/** @type {number|null} */(null);
  try{finishedMonoMs=now();}catch{clockFailed=true;}
  if(clockFailed)faultReason='invalidClock';else if(timerFailed)faultReason??='timerReleaseFailed';
  if(faultReason){blocked=true;status='isolated';result=null;errorCode=faultReason;}
  const snapshot=update(job,{status,result,errorCode,cleanup,finishedMonoMs,outcome});
  job.resolve(snapshot);job.resolve=()=>{};
  emit('ACTION_SETTLED',snapshot,job.eventSession);
  if(faultReason&&!faultHandled){
   faultHandled=true;
   if(active&&!active.terminal)try{stop(active,faultReason);}catch{}
   const waiting=pending.splice(0);
   for(const queued of waiting)stop(queued,faultReason);
   try{Promise.resolve(isolate(faultReason)).catch(()=>{});}catch{}
  }
  try{Promise.resolve(onTerminal(snapshot)).catch(()=>{});}catch{}
  return snapshot;
 }
 function schedule(){
  if(scheduled||disposed||blocked)return;
  scheduled=true;queueMicrotask(()=>{scheduled=false;void pump();});
 }
 /** 停止事实随快照版本更新；重复请求不重新设置期限。
  * @param {Job} job @param {string} reason */
 function requestStop(job,reason){
  if(job.stopReason!==null)return;
  job.stopReason=reason;update(job,{stopRequested:true});
 }
 /** @param {Job} job @param {string} reason */
 function stop(job,reason){
  if(job.terminal||job.stopReason!==null)return false;
  requestStop(job,reason);
  job.observation?.controller.abort(reason);
  if(job.context){contexts.cancel(job.context.operationRef,reason);return true;}
  if(active===job)return true;
  const index=pending.indexOf(job);if(index>=0)pending.splice(index,1);
  finish(job,reason==='deadline'?'timedOut':'cancelled',null,reason,null);schedule();return true;
 }
 /** @param {Job} job */
 async function run(job){
  let value=null,failed=false,errorCode=/** @type {string|null} */(null),cleanup=/** @type {Cleanup|null} */(null);
  /** @type {import('../contracts/action-result.js').ActionResult|null} */let targetResult=null;
  try {
   const remaining=job.snapshot.deadlineMonoMs-now();
   if(remaining<=0){requestStop(job,'deadline');finish(job,'timedOut',null,'deadline',null);return;}
   // 原记录即使已被确认释放，交接仍只依据当时绑定的那一次执行和它的终态。
   if(job.replaces){
    const prior=job.replaces.snapshot;delete job.replaces;
    if(prior.status!=='cancelled'||prior.errorCode!=='replaced'||prior.outcome==='unknown'||
       prior.cleanup?.status!=='settled'||prior.cleanup.unknownEffects?.length!==0){
     requestStop(job,'replacementUnconfirmed');finish(job,'cancelled',null,'replacementUnconfirmed',null);return;
    }
   }
   const context=operations.begin(job.scope,remaining,job.snapshot.deadlineMonoMs);job.context=context;job.eventSession=Object.freeze({sessionRef:context.sessionRef,epoch:context.epoch});job.cancelTimer();
   if(job.stopReason||context.signal.aborted||now()>=job.snapshot.deadlineMonoMs){
    requestStop(job,'deadline');update(job,{status:'settling',operationRef:context.operationRef});
    cleanup=await operations.settle(context);
    if(cleanup.status!=='settled'){blocked=true;for(const waiting of [...pending])stop(waiting,'isolated');finish(job,'isolated',null,'cleanupIncomplete',cleanup);}
    else finish(job,job.stopReason==='deadline'?'timedOut':'cancelled',null,job.stopReason,cleanup);
    return;
   }
   update(job,{status:'running',operationRef:context.operationRef,startedMonoMs:now()});
   // 先登记实际执行的静默点；不响应取消的处理器会导致清理失败和会话隔离。
   /** @type {()=>void} */let releaseWork=()=>{};
   const workSettled=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{releaseWork=resolve;});
   operations.register(context,()=>workSettled);
   /** @type {()=>void} */let cancelled=()=>{};
   const interruption=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{cancelled=resolve;});
   const abort=()=>{
    if(!job.observation||context.signal.reason!==job.observation.reason)requestStop(job,context.signal.reason==='deadline'?'deadline':'cancelled');
    cancelled();
   };
   context.signal.addEventListener('abort',abort,{once:true});
   const execute=job.execute;
   const work=Promise.resolve().then(async()=>{
    const validity=contexts.validate(context);if(!validity.valid)throw new ActionQueueError(validity.reason,'动作上下文已经失效。');
    if(execute===null)throw new ActionQueueError('missingExecutor','执行入口已释放。');
    return await execute(context);
   }).then(result=>{targetResult=readActionResult(result);return {ok:/** @type {const} */(true),value:targetResult?targetResult.data:result};},error=>({ok:/** @type {const} */(false),error})).finally(releaseWork);
   emit('ACTION_STARTED',job.snapshot,job.eventSession);
   try{
    if(context.signal.aborted)abort();
    const outcome=await Promise.race([work,interruption.then(()=>null)]);
    if(outcome?.ok===false)throw outcome.error;
    value=outcome?.ok?outcome.value:null;
    if(context.signal.aborted)abort();
    if(!job.stopReason&&!job.observation){
     const after=contexts.validate(context);if(!after.valid)throw new ActionQueueError(after.reason,'动作完成时上下文已经失效。');
     try{value=snapshotBoundedJson(value??null);}catch{throw new ActionQueueError('invalidActionResult','动作结果不符合有界JSON契约。');}
    }
   }catch(error){failed=true;errorCode=error instanceof ActionQueueError&&typeof error.code==='string'&&/^[A-Za-z][A-Za-z0-9]{0,79}$/.test(error.code)?error.code:'actionFailed';}
   finally{context.signal.removeEventListener('abort',abort);}
   if(job.stopReason===null&&now()>=job.snapshot.deadlineMonoMs)requestStop(job,'deadline');
   if(!job.observation)update(job,{status:'settling'});
   cleanup=await operations.settle(context);
   let target=/** @type {import('../contracts/action-result.js').ActionResult|null} */(targetResult);
   let resultProjectionFailed=false;
   if(target){
    try{target=settleActionResult(target,cleanup);}
    catch{resultProjectionFailed=true;}
   }
   if(target)value=target.data;
   if(cleanup.status!=='settled'){blocked=true;for(const waiting of [...pending])stop(waiting,'isolated');finish(job,'isolated',target?value:null,'cleanupIncomplete',cleanup,target?'unknown':null);return;}
   const observation=job.observation;
   if(observation&&!job.stopReason&&!resultProjectionFailed&&!cleanup.unknownEffects?.length){
    const {plan,controller}=observation;
    const verified='entered' in plan?observation.reason==='dimensionChange'&&cleanup.unknownEffects?.length===0&&
      target===plan.entered&&target.outcome==='partial':
      observation.reason==='positionCorrection'&&cleanup.confirmedChanges?.some(fact=>fact.effectRef===plan.effect&&(plan.pearl?
        fact.description.kind==='itemUse'&&fact.description.targetRef===plan.pearl.targetRef:fact.description.kind==='interact'));
    if(!verified||!target||failed||context.signal.reason!==observation.reason)requestStop(job,observation.reason);
    else {
     // 保留运行中的同一请求及原绝对期限。旧上下文、租约和写权限已全部收回。
     try{
      while(!job.stopReason){
       if(now()>=job.snapshot.deadlineMonoMs){requestStop(job,'deadline');break;}
       const observed='entered' in plan?plan.poll():plan.poll(target);
       if(now()>=job.snapshot.deadlineMonoMs)requestStop(job,'deadline');
       if(job.stopReason)break;
       if(observed!==null){
        const waiting='pending' in observed;
        const checked=readActionResult(waiting?observed.pending:observed);
        if(!checked||waiting&&checked.outcome!=='partial')throw new TypeError('观察结果未签发。');
        if('entered' in plan&&(!observation.exitSeen||checked.outcome!=='achieved'||!plan.commit(checked)))
          throw new Error('出口位置未由本次传送确认。');
        if('pearl' in plan&&plan.pearl&&!waiting&&!plan.pearl.commit(checked))throw new Error('末影珍珠的落点归属未确认。');
        target=checked;value=checked.data;
        if(!waiting)break;
       }
       const until=Math.min(job.snapshot.deadlineMonoMs,now()+50);
       const listen='entered' in plan?plan.listen:plan.pearl?.listen;
       if(listen){
        const ready=new AbortController(),off=listen(()=>ready.abort());
        try{await clock.waitUntil(until,AbortSignal.any([ready.signal,controller.signal]));}
        catch(error){if(!ready.signal.aborted)throw error;}
        finally{off();}
       }else await clock.waitUntil(until,controller.signal);
      }
     }catch{
      if(!job.stopReason&&now()>=job.snapshot.deadlineMonoMs)requestStop(job,'deadline');
      if(!job.stopReason)resultProjectionFailed=true;
     }
    }
   }
   if(job.stopReason){finish(job,job.stopReason==='deadline'?'timedOut':'cancelled',target?value:null,job.stopReason,cleanup,target?(resultProjectionFailed||cleanup.unknownEffects?.length?'unknown':target.outcome):null);return;}
   if(resultProjectionFailed){finish(job,'uncertain',value,'invalidActionResult',cleanup,'unknown');return;}
   if(cleanup.unknownEffects?.length){finish(job,'uncertain',target?value:null,'unknownEffects',cleanup,target?'unknown':null);return;}
   if(target){finish(job,target.outcome==='achieved'?'succeeded':target.outcome==='unknown'?'uncertain':'failed',value,errorCode,cleanup,target.outcome);return;}
   finish(job,failed?'failed':'succeeded',failed?null:value,errorCode,cleanup);
  }catch(error){
   if(job.context===null&&error instanceof ActionAdmissionError){
    const reason=job.stopReason??error.code;
    finish(job,job.stopReason==='deadline'?'timedOut':job.stopReason!==null||error.code==='disposed'?'cancelled':'failed',null,reason,null);
    return;
   }
   blocked=true;for(const waiting of [...pending])stop(waiting,'isolated');
   try{Promise.resolve(isolate('queueExecutionFailed')).catch(()=>{});}catch{}
   if(job.context){try{cleanup=await operations.settle(job.context);}catch{}}
   finish(job,'isolated',null,'queueExecutionFailed',cleanup);
  }
 }
 async function pump(){
  if(active||blocked||disposed)return;
  const job=pending.shift();if(!job)return;
  active=job;
  try{await run(job);}finally{active=null;schedule();}
 }
 /** @param {Job|null} target @param {Replacement} replace @param {AuthorizationScope} scope @param {number} time */
 function matchesReplacement(target,replace,scope,time){
  return !!target&&target===active&&target.requestRef===replace.requestRef&&target.context!==null&&
   target.context.operationRef===replace.operationRef&&target.snapshot.status==='running'&&
   !target.terminal&&!target.stopReason&&!target.context.signal.aborted&&time<target.snapshot.deadlineMonoMs&&
   target.scope.botRef===scope.botRef&&target.scope.permissions.length===scope.permissions.length&&
   scope.permissions.every(permission=>target.scope.permissions.includes(permission));
 }
 /** @param {{requestRef?:string,fingerprint:string,scope:AuthorizationScope,replace?:Replacement,budgetMs?:number,execute:(context:ActionContext)=>unknown|Promise<unknown>}} options */
 function enqueue({requestRef=randomUUID(),fingerprint,scope,replace,budgetMs=defaultTimeoutMs,execute}){
  if(typeof requestRef!=='string'||requestRef.length<1||requestRef.length>200||/[\u0000-\u001f]/.test(requestRef)||typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint)||typeof execute!=='function')throw new TypeError('动作请求标识、摘要或执行入口无效。');
  if(!scope||typeof scope.botRef!=='string'||!scope.botRef||scope.botRef.length>200||!Array.isArray(scope.permissions)||scope.permissions.length===0||scope.permissions.length>64||new Set(scope.permissions).size!==scope.permissions.length||scope.permissions.some(value=>typeof value!=='string'||value.length===0||value.length>128))throw new TypeError('动作授权范围无效。');
  const stableScope=Object.freeze({botRef:scope.botRef,permissions:Object.freeze([...scope.permissions])});
  const previous=jobs.get(requestRef);
  if(previous){
   if(previous.fingerprint!==fingerprint||JSON.stringify(previous.scope)!==JSON.stringify(stableScope))throw new ActionQueueError('requestConflict','请求标识已用于不同动作或授权范围。','rejected');
   return Object.freeze({requestRef,done:previous.done,snapshot:()=>previous.snapshot});
  }
  if(disposed||blocked)throw new ActionQueueError(disposed?'disposed':'isolated','动作队列已经关闭或隔离。','rejected');
  if(jobs.size>=maxRetained)throw new ActionQueueError('historyCapacity','操作记录容量已满，请确认终态后释放记录。','rejected');
  if(pending.length>=maxQueued)throw new ActionQueueError('queueCapacity','等待队列已满。','rejected');
  if(!Number.isFinite(budgetMs)||budgetMs<=0||budgetMs>defaultTimeoutMs)throw new RangeError('动作期限不能超过队列上限。');
  const submittedMonoMs=now(),deadlineMonoMs=submittedMonoMs+budgetMs;
  if(!Number.isFinite(deadlineMonoMs))throw new RangeError('动作绝对期限无效。');
  const concurrent=jobs.get(requestRef);
  if(concurrent){
   if(concurrent.fingerprint!==fingerprint||JSON.stringify(concurrent.scope)!==JSON.stringify(stableScope))throw new ActionQueueError('requestConflict','请求标识已用于不同动作或授权范围。','rejected');
   return Object.freeze({requestRef,done:concurrent.done,snapshot:()=>concurrent.snapshot});
  }
  if(disposed||blocked)throw new ActionQueueError(disposed?'disposed':'isolated','动作队列已经关闭或隔离。','rejected');
  if(jobs.size>=maxRetained)throw new ActionQueueError('historyCapacity','操作记录容量已满，请确认终态后释放记录。','rejected');
  if(pending.length>=maxQueued)throw new ActionQueueError('queueCapacity','等待队列已满。','rejected');
  const target=replace?active:null;
  if(replace&&(!target||!matchesReplacement(target,replace,stableScope,submittedMonoMs)))
   throw new ActionQueueError('operationNotRunning','原行为已经停止或发生变化。','rejected');
  /** @type {(snapshot:Snapshot)=>void} */let resolve=()=>{};
  const done=new Promise(/** @param {(snapshot:Snapshot)=>void} finish */finish=>{resolve=finish;});
  /** @type {Job} */const job={requestRef,fingerprint,scope:stableScope,execute,context:null,
   snapshot:Object.freeze({requestRef,operationRef:null,status:'queued',outcome:null,stopRequested:false,submittedMonoMs,deadlineMonoMs,startedMonoMs:null,finishedMonoMs:null,result:null,errorCode:null,cleanup:null}),
   done,resolve,cancelTimer:()=>{},stopReason:null,terminal:false,installing:true,proposed:null,eventSession:null};
  jobs.set(requestRef,job);pending.push(job);revision++;
  /** @type {(()=>void)|null} */let handle=null;
  let released=false,releasing=false,releaseFailed=false;
  function cancelTimer(){
   if(released||releasing)return;
   if(releaseFailed||handle===null)throw new ActionQueueError('timerReleaseFailed','队列计时器释放尚未确认。');
   releasing=true;
   try{
    const result=/** @type {unknown} */(handle());
    if(result&&(typeof result==='object'||typeof result==='function')&&typeof /** @type {any} */(result).then==='function'){
     void Promise.resolve(result).catch(()=>{});throw new ActionQueueError('timerReleaseFailed','队列计时器取消必须同步完成。');
    }
    released=true;timers.delete(cancelTimer);
   }catch(error){releaseFailed=true;throw error;}
   finally{releasing=false;}
  }
  job.cancelTimer=cancelTimer;timers.add(cancelTimer);
  try{
   handle=clock.scheduleAt(deadlineMonoMs,()=>stop(job,'deadline'));
   if(typeof handle!=='function')throw new ActionQueueError('timerInstallationFailed','队列计时器缺少有效取消句柄。');
  }catch{
   releaseFailed=true;job.installing=false;faultReason??='timerInstallationFailed';blocked=true;
   const index=pending.indexOf(job);if(index>=0)pending.splice(index,1);
   finish(job,'isolated',null,faultReason,null);
   throw new ActionQueueError('timerInstallationFailed','队列接纳计时器未确认，角色已隔离。');
  }
  job.installing=false;
  if(job.proposed){const proposed=job.proposed;job.proposed=null;finish(job,proposed.status,proposed.result,proposed.errorCode,proposed.cleanup,proposed.outcome);}
  // 容量、幂等、权限和计时器全部接纳后才能停止旧行为。安装计时器期间的重入不能改变替换目标。
  if(replace&&target&&!job.terminal){
   try{
    const allowed=replace.permitted(),time=now();
    if(time>=deadlineMonoMs)stop(job,'deadline');
    else if(!allowed||!replace.permitted()||job.terminal||job.stopReason||blocked||disposed||!matchesReplacement(target,replace,stableScope,time))
     stop(job,'replacementStale');
    else{
     job.replaces=target;
     if(!stop(target,'replaced'))stop(job,'replacementStale');
    }
   }catch{stop(job,'replacementUnconfirmed');}
  }
  schedule();return Object.freeze({requestRef,done,snapshot:()=>job.snapshot});
 }
 /** @param {string} requestRef @param {string} [reason] */
 function cancel(requestRef,reason='cancelled'){const job=jobs.get(requestRef);return job?stop(job,reason):false;}
 /** @param {string} reason @param {PositionObservation|null} [next] */
 function invalidate(reason,next=null){
  const current=active;
  const context=current?.context;
  /** @type {PositionObservation|PortalObservation|null} */let handoff=null;
  if(current&&context&&current.snapshot.status==='running'&&!current.observation&&!current.stopReason&&!context.signal.aborted){
   if(reason==='positionCorrection'&&next&&current.context===next.context&&!('entered' in next)&&
      (next.pearl?context.authorizationScope.permissions.includes('itemUse')&&context.authorizationScope.permissions.includes('motion'):
        context.authorizationScope.permissions.includes('interact'))&&typeof next.poll==='function')handoff=next;
   if(reason==='dimensionChange'&&!next&&observePortal&&context.authorizationScope.permissions.includes('motion')){
    try{
     const plan=observePortal(context);
     if(plan?.context===context&&readActionResult(plan.entered)?.outcome==='partial'&&
        typeof plan.arrival==='function'&&typeof plan.poll==='function'&&typeof plan.listen==='function'&&
        typeof plan.commit==='function')handoff=plan;
    }catch{}
   }
  }
  if(handoff&&current){
   const controller=new AbortController();
   current.observation={plan:handoff,reason:'entered' in handoff?'dimensionChange':'positionCorrection',controller,exitSeen:false,bedSeen:false};
   try{if(!('entered' in handoff))handoff.onHandoff?.(controller.signal);}catch{stop(current,reason);}
  }
  let expected=false;
  const watch=current?.observation;
  if(!handoff&&reason==='positionCorrection'&&watch&&!watch.exitSeen&&!watch.controller.signal.aborted){
   const {plan}=watch;
   try{
    if(!('entered' in plan)&&plan.sameBed?.()===true){
     // 入床元数据之后可再收到一次同床的绝对坐标。它不消耗离床资格，也不授予控制。
     expected=!watch.bedSeen;
     watch.bedSeen=true;
    }else{
     watch.exitSeen=true;
     expected='entered' in plan?plan.arrival()===true:plan.leavingBed?.()===true;
    }
   }catch{expected=false;}
  }
  for(const job of [...jobs.values()])if(!job.terminal&&(!(handoff||expected)||job!==current))stop(job,reason);
 }
 /** 只有调用方确认终态后才能释放；有未知效果的记录必须继续保留以防重复副作用。
  * @param {string} requestRef */
 function acknowledge(requestRef){
  const job=jobs.get(requestRef);
  // 先发布终态且确认收尾，才能释放记录；隔离与未知状态继续保留。
  if(!job||!job.terminal||job.snapshot.outcome==='unknown'||['queued','running','settling','isolated','uncertain'].includes(job.snapshot.status))return false;
  if(job.snapshot.cleanup===null&&job.snapshot.operationRef!==null||job.snapshot.cleanup?.unknownEffects?.length||job.snapshot.cleanup?.status!=='settled'&&job.snapshot.operationRef!==null)return false;
  jobs.delete(requestRef);revision++;return true;
 }
 function dispose(){
  if(disposing)return disposing;
  /** @type {(results:readonly Snapshot[])=>void} */let complete=()=>{};
  disposing=new Promise(/** @param {(results:readonly Snapshot[])=>void} resolve */resolve=>{complete=resolve;});
  disposed=true;revision++;const owned=[...jobs.values()];invalidate('disposed');
  Promise.all(owned.map(job=>job.done)).then(results=>{eventListeners.clear();complete(Object.freeze(results));});
  return disposing;
 }
 return Object.freeze({enqueue,cancel,invalidate,acknowledge,dispose,subscribeEvents,getRevision:()=>revision.toString(),
  inspect:()=>Object.freeze({active:active?.snapshot??null,pending:Object.freeze(pending.map(job=>job.snapshot)),retained:jobs.size,blocked,disposed,pendingTimers:timers.size}),
  list:()=>Object.freeze([...jobs.values()].map(job=>job.snapshot)),
  /** @param {string} requestRef */get:requestRef=>jobs.get(requestRef)?.snapshot??null});
}
