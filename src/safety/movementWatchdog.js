import {createMovementPolicy,hasMovementProgress} from './movement.js';

/** @typedef {import('../contracts/kernel.js').PositionObservation} PositionObservation */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} Validity */
/** @typedef {{startMonoMs:number,endMonoMs:number}} WorkInterval */
/** @typedef {{position:import('../contracts/kernel.js').Position,from:number,until:number,sampled:number,revision:number,continuityRef:string}} Sample */
/** @typedef {{ref:object,epoch:number,dimensionEpoch:number,start:number,deadline:number,samples:Sample[],failure:string|null,nextCheck:number,cancelTimer:()=>void}} Movement */

/** @param {{policy:import('./movement.js').MovementPolicy,clock:import('../contracts/kernel.js').ClockPort,getScope:()=>import('../contracts/kernel.js').SessionScope,validateContext:(context:import('../contracts/kernel.js').ActionContext)=>Validity,currentPosition:()=>PositionObservation,workPort:{activeIntervals:(ref:object)=>readonly WorkInterval[],currentActivity:(ref:object)=>{active:boolean,hardDeadlineMonoMs:number|null}},canFinish:(ref:object)=>boolean,onFailure:(reason:string,ref:object)=>unknown}} options */
export function createMovementWatchdog({policy,clock,getScope,validateContext,currentPosition,workPort,canFinish,onFailure}) {
  const progressPolicy=createMovementPolicy(policy);
  /** @type {Movement|null} */
  let movement=null;
  let disposed=false;
  let checking=false;
  /** @param {string} reason @returns {Validity} */
  function fail(reason) {
    if(movement&&!movement.failure) {
      movement.failure=reason;movement.cancelTimer();
      try {Promise.resolve(onFailure(reason,movement.ref)).catch(()=>{});}catch{}
    }
    return {valid:false,reason:movement?.failure??reason};
  }
  /** @param {number} now @returns {WorkInterval[]} */
  function intervals(now) {
    if(!movement) return [];
    const source=[...workPort.activeIntervals(movement.ref)];
    for(const item of source) if(!Number.isFinite(item.startMonoMs)||!Number.isFinite(item.endMonoMs)||item.startMonoMs<movement.start||item.endMonoMs<item.startMonoMs||item.endMonoMs>now) throw new Error('invalidWorkInterval');
    source.sort((a,b)=>a.startMonoMs-b.startMonoMs);
    /** @type {WorkInterval[]} */
    const merged=[];
    for(const item of source) {
      if(item.endMonoMs===item.startMonoMs) continue;
      const last=merged.at(-1);
      if(last&&item.startMonoMs<=last.endMonoMs) last.endMonoMs=Math.max(last.endMonoMs,item.endMonoMs);
      else merged.push({...item});
    }
    return merged;
  }
  /** @param {number} realTime @param {WorkInterval[]} work */
  function effectiveAt(realTime,work) {
    if(!movement) return 0;
    const start=movement.start;
    return realTime-start-work.reduce((total,item)=>total+Math.max(0,Math.min(realTime,item.endMonoMs)-Math.max(start,item.startMonoMs)),0);
  }
  /** @param {number} activeTime @param {WorkInterval[]} work */
  function realAt(activeTime,work) {
    if(!movement) return 0;
    let cursor=movement.start;let elapsed=0;
    for(const item of work) {
      const segment=item.startMonoMs-cursor;
      if(activeTime<elapsed+segment) return cursor+activeTime-elapsed;
      elapsed+=segment;cursor=item.endMonoMs;
    }
    return cursor+activeTime-elapsed;
  }
  /** @param {number} time */
  function positionAt(time) {return movement?.samples.slice().reverse().find(sample=>sample.from<=time&&(time<sample.until||(sample.from===sample.until&&time===sample.from)))??null;}
  /** @param {PositionObservation} observation @returns {Validity} */
  function capture(observation) {
    if(!movement) return {valid:false,reason:'noMovement'};
    const scope=getScope();
    if(scope.epoch!==movement.epoch||scope.dimensionEpoch!==movement.dimensionEpoch) return fail('staleMovementScope');
    if(observation.reason!==null||!observation.value||!observation.coverage) return fail('positionUnknown');
    if(observation.epoch!==movement.epoch||observation.dimensionEpoch!==movement.dimensionEpoch) return fail('stalePosition');
    const point=observation.value;const coverage=observation.coverage;
    if(![point.x,point.y,point.z,observation.sampledMonoMs,coverage.validFromMonoMs,coverage.validUntilMonoMs].every(Number.isFinite)||coverage.validFromMonoMs>observation.sampledMonoMs||coverage.validUntilMonoMs<observation.sampledMonoMs||observation.sampledMonoMs>clock.nowMonoMs()||!coverage.continuityRef||!Number.isSafeInteger(observation.stateRevision)||observation.stateRevision<0) return fail('invalidPosition');
    const last=movement.samples.at(-1);
    if(last&&coverage.continuityRef!==last.continuityRef) return fail('positionContinuityInterrupted');
    if(last&&observation.stateRevision===last.revision) {
      if(point.x!==last.position.x||point.y!==last.position.y||point.z!==last.position.z||observation.sampledMonoMs!==last.sampled||coverage.validFromMonoMs!==last.from||coverage.validUntilMonoMs!==last.until) return fail('inconsistentPositionRevision');
      return {valid:true};
    }
    if(last&&(observation.sampledMonoMs<last.sampled||observation.stateRevision<last.revision||coverage.validFromMonoMs<last.from)) return fail('unorderedPosition');
    if(last&&last.until>coverage.validFromMonoMs) last.until=coverage.validFromMonoMs;
    movement.samples.push({position:{...point},from:coverage.validFromMonoMs,until:coverage.validUntilMonoMs,sampled:observation.sampledMonoMs,revision:observation.stateRevision,continuityRef:coverage.continuityRef});
    return {valid:true};
  }
  /** @param {number} at @param {WorkInterval[]} work @param {{active:boolean,hardDeadlineMonoMs:number|null}} activity @returns {{valid:true,nextDeadline:number}|{valid:false,reason:string}} */
  function evaluate(at,work,activity) {
    if(!movement)return {valid:false,reason:'noMovement'};
    if(at>=movement.deadline)return {valid:false,reason:'movementExpired'};
    const effective=effectiveAt(at,work);const current=positionAt(at);
    if(!current)return {valid:false,reason:'positionCoverageMissing'};
    let nextDeadline=movement.deadline;
    if(activity.active) {
      if(activity.hardDeadlineMonoMs===null||!Number.isFinite(activity.hardDeadlineMonoMs)||activity.hardDeadlineMonoMs<=at)return {valid:false,reason:'invalidWorkDeadline'};
      nextDeadline=Math.min(nextDeadline,activity.hardDeadlineMonoMs);
    } else if(effective>=progressPolicy.windowMs) {
      const boundary=positionAt(realAt(effective-progressPolicy.windowMs,work));
      if(!boundary)return {valid:false,reason:'positionCoverageMissing'};
      if(boundary.continuityRef!==current.continuityRef)return {valid:false,reason:'positionContinuityInterrupted'};
      if(!hasMovementProgress(boundary.position,current.position,progressPolicy))return {valid:false,reason:'insufficientDisplacement'};
      const boundaryEnd=realAt(effectiveAt(boundary.until,work)+progressPolicy.windowMs,work);
      if(boundaryEnd>at)nextDeadline=Math.min(nextDeadline,boundaryEnd);
    } else nextDeadline=Math.min(nextDeadline,at+progressPolicy.windowMs-effective);
    if(current.until<=at)return {valid:false,reason:'positionCoverageEnded'};
    return {valid:true,nextDeadline:Math.min(nextDeadline,current.until)};
  }
  /** @param {PositionObservation} [incoming] @returns {Validity} */
  function refresh(incoming) {
    if(disposed)return {valid:false,reason:'disposed'};
    if(!movement)return {valid:true};
    if(movement.failure)return {valid:false,reason:movement.failure};
    if(checking)return {valid:false,reason:'reentrantMovementCheck'};
    checking=true;
    try {
      const now=clock.nowMonoMs();
      if(now>=movement.deadline)return fail('movementExpired');
      const work=intervals(now);const activity=workPort.currentActivity(movement.ref);
      // 新样本不能取消已到期而尚未核验的窗口或覆盖期限。
      while(movement.nextCheck<now) {
        const due=movement.nextCheck;
        const actual=work.find(item=>item.startMonoMs<=due&&due<item.endMonoMs);
        const pastActivity=actual?{active:true,hardDeadlineMonoMs:actual.endMonoMs===now&&activity.active?activity.hardDeadlineMonoMs:actual.endMonoMs}:{active:false,hardDeadlineMonoMs:null};
        const past=evaluate(due,work,pastActivity);
        if(!past.valid)return fail(past.reason);
        if(past.nextDeadline<=due)return fail('movementDeadlineInvalid');
        movement.nextCheck=past.nextDeadline;
      }
      const captured=capture(incoming??currentPosition());if(!captured.valid)return captured;
      const result=evaluate(now,work,activity);if(!result.valid)return fail(result.reason);
      movement.nextCheck=result.nextDeadline;
      movement.cancelTimer();movement.cancelTimer=clock.scheduleAt(result.nextDeadline,()=>{refresh();});
      const effective=effectiveAt(now,work);
      const minimumTime=realAt(Math.max(0,effective-progressPolicy.windowMs),work);
      movement.samples=movement.samples.filter(sample=>sample.until>=minimumTime);
      // 同一实际作业暂停时刻只保留最新可信位置。
      movement.samples=movement.samples.filter((sample,index,list)=>!list.slice(index+1).some(later=>effectiveAt(later.sampled,work)===effectiveAt(sample.sampled,work)));
      return {valid:true};
    } catch {return fail('movementObservationInvalid');}
    finally {checking=false;}
  }
  /** @param {import('../contracts/kernel.js').ActionContext} context */
  function start(context) {
    if(disposed) return {valid:false,reason:'disposed'};
    const validity=validateContext(context);if(!validity.valid) return validity;
    if(!Number.isFinite(context.operationDeadlineMonoMs)||context.operationDeadlineMonoMs<context.deadlineMonoMs)return {valid:false,reason:'invalidOperationDeadline'};
    if(!movement) movement={ref:Object.freeze({}),epoch:context.epoch,dimensionEpoch:context.dimensionEpoch,start:clock.nowMonoMs(),deadline:context.operationDeadlineMonoMs,samples:[],failure:null,nextCheck:Infinity,cancelTimer:()=>{}};
    const checked=refresh();return checked.valid?{valid:true,movementRef:movement.ref}:checked;
  }
  /** @param {PositionObservation} observation */
  function recordPosition(observation) {return refresh(observation);}
  /** @param {object} ref */
  function finish(ref) {if(!movement||movement.ref!==ref||!canFinish(ref))return false;movement.cancelTimer();movement=null;return true;}
  /** @param {string} [reason] */
  function invalidateContinuity(reason='positionContinuityInterrupted') {if(movement)fail(reason);}
  function dispose() {if(disposed)return;disposed=true;movement?.cancelTimer();movement=null;}
  return Object.freeze({readPort:Object.freeze({check:refresh,getMovementRef:()=>movement?.ref??null,inspect:()=>movement?Object.freeze({movementRef:movement.ref,startMonoMs:movement.start,failure:movement.failure}):null}),writePort:Object.freeze({start,recordPosition,refresh,finish,invalidateContinuity,dispose})});
}
