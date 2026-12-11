import { createResourceScope } from './resourceScope.js';

/** @typedef {import('../contracts/kernel.js').SessionSnapshot} SessionSnapshot */
/** @typedef {import('../contracts/kernel.js').LifecycleContext} LifecycleContext */
/** @typedef {import('../contracts/connection.js').ReadyEvent} ReadyEvent */
/** @typedef {import('../contracts/connection.js').Connection} Connection */
/** @typedef {import('../contracts/connection.js').ConnectionDriver} ConnectionDriver */
/** @typedef {import('../contracts/connection.js').ConnectionSessionScope} ConnectionSessionScope */
/** @typedef {import('../contracts/connection.js').ConnectionSessionPort} ConnectionSessionPort */
/** @typedef {{status:'accepted'|'conflict'|'rejected',reason:string}} SessionReceipt */
/** @typedef {{phase:'waiting'|'pending'|'submitted',controller:AbortController,request:import('../contracts/connection.js').RespawnRequest|null}} DeathRequest */

/** @param {{sessionRef:string,clock:import('../contracts/kernel.js').ClockPort,driver:ConnectionDriver,connectionKey:string,connectTimeoutMs:number,cleanupTimeoutMs:number,eventSink?:(event:Readonly<{type:string,snapshot:SessionSnapshot,reason:string}>)=>void,onHostStop?:(reason:string)=>void}} options */
export function createBotSession({sessionRef,clock,driver,connectionKey,connectTimeoutMs,cleanupTimeoutMs,eventSink=()=>{},onHostStop=()=>{}}) {
  if(!sessionRef||!connectionKey||![connectTimeoutMs,cleanupTimeoutMs].every(n=>Number.isFinite(n)&&n>0)) throw new TypeError('会话装配参数无效。');
  /** @type {SessionSnapshot} */
  let snapshot=Object.freeze({sessionRef,state:'idle',epoch:0,dimensionEpoch:0,executionGeneration:0,gameVersion:'1.21.1',dimensionRef:null,isolated:false});
  /** @type {SessionSnapshot|null} */let connectionSnapshot=null;
  /** @type {ConnectionSessionScope|null} */let connectionScope=null;
  /** @type {Set<(snapshot:SessionSnapshot,reason:string)=>void>} */
  const invalidationListeners=new Set();
  /** @type {Set<(event:import('../contracts/player-application.js').PlayerLifecycleEvent)=>unknown>} */
  const eventListeners=new Set();
  let eventSequence=0,dispatchingEvents=false;
  /** @type {import('../contracts/player-application.js').PlayerLifecycleEvent[]} */const pendingEvents=[];
  /** @param {(event:import('../contracts/player-application.js').PlayerLifecycleEvent)=>unknown} listener */
  function subscribeEvents(listener) {
    if(disposing||typeof listener!=='function'||eventListeners.size>=256)throw new TypeError('生命周期订阅不可用。');
    eventListeners.add(listener);return ()=>{eventListeners.delete(listener);};
  }
  const resources=createResourceScope({clock});
  /** @type {{identity:object,connection:Connection|null,controller:AbortController,cancelTimer:()=>void,epoch:number,synchronizationDeadline:number|null,configurationEpoch:number,transitionRevision:number,timerToken:object|null,worldBound:boolean,death:DeathRequest|null,expectedDimensionRef:string|null,cleanupDeadlineMonoMs:number|null,cleanupIssues:unknown[],requestClose:(deadlineMonoMs:number)=>Promise<void>}|null} */
  let active=null;
  /** @type {ReturnType<typeof resources.settle>|null} */
  let closing=null;
  /** @type {ReturnType<typeof resources.dispose>|null} */
  let disposing=null;
  /** @type {number|null} */let cleanupDeadlineMonoMs=null;
  /** @type {Promise<import('./resourceScope.js').ScopeResult>|null} */let clockFailureCleanup=null;
  let serial=0;
  let hostStopRequested=false;
  let closingRequested=false;
  function lockCleanupDeadline() {
    if(cleanupDeadlineMonoMs===null) {
      const now=clock.nowMonoMs();const deadline=now+cleanupTimeoutMs;
      if(!Number.isFinite(now)||now<0||!Number.isFinite(deadline))throw new RangeError('会话清理需要有效的绝对单调期限。');
      cleanupDeadlineMonoMs=deadline;
    }
    if(active&&active.cleanupDeadlineMonoMs===null)active.cleanupDeadlineMonoMs=cleanupDeadlineMonoMs;
    return cleanupDeadlineMonoMs;
  }
  /** @param {Partial<SessionSnapshot>} change */
  function update(change) {snapshot=Object.freeze({...snapshot,...change});}
  /** @param {string} type @param {string} reason */
  function emit(type,reason) {
    pendingEvents.push(Object.freeze({schemaVersion:1,sequence:++eventSequence,type,snapshot,reason}));
    if(dispatchingEvents)return;dispatchingEvents=true;
    try{while(pendingEvents.length){const event=/** @type {import('../contracts/player-application.js').PlayerLifecycleEvent} */(pendingEvents.shift());
      try {Promise.resolve(eventSink(event)).catch(()=>{});} catch {}
      for(const listener of [...eventListeners])try{Promise.resolve(listener(event)).catch(()=>{});}catch{}
      if(event.type==='disposed')eventListeners.clear();
    }}finally{dispatchingEvents=false;}
  }
  /** @param {string} reason */
  function invalidate(reason) {
    update({executionGeneration:snapshot.executionGeneration+1});
    for(const listener of [...invalidationListeners]) {try {Promise.resolve(listener(snapshot,reason)).catch(()=>isolate('invalidationFailed'));} catch {isolate('invalidationFailed');}}
  }
  /** @param {string} reason */
  function requestHostStop(reason) {
    if(hostStopRequested) return;hostStopRequested=true;
    try{Promise.resolve(onHostStop(reason)).catch(()=>emit('hostStopFailed',reason));}catch{emit('hostStopFailed',reason);}
  }
  /** 时钟故障时先撤销游戏资格，释放状态保持未知并要求宿主停止。
   * 0仅用于已失败清理的立即停止分支，不取得清理成功或有效期限资格。
   * @param {string} reason */
  function failClockCleanup(reason) {
    if(clockFailureCleanup)return clockFailureCleanup;
    /** @type {(result:import('./resourceScope.js').ScopeResult)=>void} */let finish=()=>{};
    clockFailureCleanup=new Promise(/** @param {(result:import('./resourceScope.js').ScopeResult)=>void} resolve */resolve=>{finish=resolve;});
    const current=active;closingRequested=true;
    if(!snapshot.isolated){update({isolated:true,state:snapshot.state==='disposed'?'disposed':'isolated',dimensionRef:null});invalidate(reason);emit('isolated',reason);}
    requestHostStop(reason);
    if(current){try{current.controller.abort(reason);}catch(error){current.cleanupIssues.push(error);}cancelActiveTimer(current);}
    closing??=clockFailureCleanup;
    let pending;
    try{pending=resources.dispose({deadlineMonoMs:0});}
    catch{pending=Promise.resolve(/** @type {import('./resourceScope.js').ScopeResult} */(Object.freeze({status:'failed',released:Object.freeze([]),pending:Object.freeze([]),issues:Object.freeze([Object.freeze({code:/** @type {const} */('cleanupClockFailed')})])})));}
    pending.then(result=>{
      if(active===current)active=null;
      const summary=Object.freeze({...result,status:/** @type {const} */('failed'),issues:Object.freeze([...result.issues,Object.freeze({code:/** @type {const} */('cleanupClockFailed')})])});
      finish(summary);emit('disconnected',reason);
    },()=>{finish(Object.freeze({status:'failed',released:Object.freeze([]),pending:Object.freeze([]),issues:Object.freeze([Object.freeze({code:/** @type {const} */('cleanupClockFailed')})])}));});
    return clockFailureCleanup;
  }
  /** @param {string} reason */
  function isolate(reason) {
    let deadlineMonoMs;
    try{deadlineMonoMs=lockCleanupDeadline();}
    catch{void failClockCleanup('cleanupClockFailed');return;}
    active?.requestClose(deadlineMonoMs);
    if(!snapshot.isolated){update({isolated:true,state:snapshot.state==='disposed'?'disposed':'isolated'});invalidate(reason);emit('isolated',reason);}
    requestHostStop(reason);disconnect(reason);
  }
  /** @param {string} [reason] @returns {SessionReceipt} */
  function disconnect(reason='requested') {
    if(closingRequested||closing||!active) return {status:'accepted',reason:'alreadyClosingOrClosed'};
    const current=active;let deadlineMonoMs;try{deadlineMonoMs=lockCleanupDeadline();}catch{void failClockCleanup('cleanupClockFailed');return {status:'accepted',reason:'cleanupClockFailed'};}closingRequested=true;
    if(snapshot.state!=='disposed'&&!snapshot.isolated) update({state:'closing',dimensionRef:null});
    invalidate(reason);current.controller.abort(reason);cancelActiveTimer(current);
    closing=resources.settle(current.identity,{deadlineMonoMs});
    emit('closing',reason);
    closing.then(result=>{
      current.requestClose(deadlineMonoMs);
      if(active!==current) return;
      active=null;
      if(result.status==='timeout'||result.pending.length||result.issues.length) {isolate('cleanupIncomplete');}
      else if(snapshot.state!=='disposed'&&!snapshot.isolated) update({state:'idle',dimensionRef:null});
      emit('disconnected',reason);
    });
    return {status:'accepted',reason:'closing'};
  }
  /** @param {NonNullable<typeof active>} current */
  function cancelActiveTimer(current) {
    const cancel=current.cancelTimer;current.cancelTimer=()=>{};current.timerToken=null;
    try{
      const result=/** @type {unknown} */(cancel());
      if(result&&(typeof result==='object'||typeof result==='function')&&typeof /** @type {any} */(result).then==='function') {
        void Promise.resolve(result).catch(()=>{});throw new TypeError('会话计时器必须同步释放。');
      }
      return true;
    }catch(error){current.cleanupIssues.push(error);return false;}
  }
  function isClosedOrIsolated() {return snapshot.state==='disposed'||snapshot.isolated;}
  /** @param {string} [key] @returns {SessionReceipt} */
  function connect(key=connectionKey) {
    if(key!==connectionKey) return {status:'conflict',reason:'differentConnection'};
    if(snapshot.state==='disposed'||snapshot.isolated) return {status:'rejected',reason:snapshot.state==='disposed'?'disposed':'isolated'};
    if(active) return {status:closingRequested||closing?'conflict':'accepted',reason:closingRequested||closing?'closing':'alreadyConnected'};
    closing=null;closingRequested=false;cleanupDeadlineMonoMs=null;
    update({state:'connecting',epoch:snapshot.epoch+1,dimensionEpoch:snapshot.dimensionEpoch+1,dimensionRef:null});
    invalidate('connecting');
    if(snapshot.state!=='connecting'||snapshot.isolated||disposing) return {status:'rejected',reason:'connectionInvalidated'};
    const controller=new AbortController();
    const context=Object.freeze({contextRef:sessionRef+':lifecycle:'+ ++serial,sessionRef,signal:controller.signal,clock,deadlineMonoMs:clock.nowMonoMs()+connectTimeoutMs});
    const current={identity:Object.freeze({}),connection:/** @type {Connection|null} */(null),controller,cancelTimer:()=>{},epoch:snapshot.epoch,synchronizationDeadline:/** @type {number|null} */(context.deadlineMonoMs),configurationEpoch:0,transitionRevision:0,timerToken:/** @type {object|null} */(null),worldBound:false,death:/** @type {DeathRequest|null} */(null),expectedDimensionRef:/** @type {string|null} */(null),cleanupDeadlineMonoMs:/** @type {number|null} */(null),cleanupIssues:/** @type {unknown[]} */([]),requestClose};
    active=current;
    const onDisconnect=()=>{if(active===current&&snapshot.epoch===current.epoch) disconnect('remoteDisconnected');};
    /** @param {ReadyEvent} event */
    const onReady=(event)=>{
      const revision=current.transitionRevision,deadline=current.synchronizationDeadline,dimensionRef=event.dimensionRef;
      const eligible=()=>transitionCurrent(current,revision)&&current.connection!==null&&current.death===null&&deadline!==null&&current.synchronizationDeadline===deadline&&['connecting','synchronizing'].includes(snapshot.state)&&event.dimensionEpoch===snapshot.dimensionEpoch&&event.executionGeneration===snapshot.executionGeneration&&Boolean(dimensionRef)&&event.dimensionRef===dimensionRef&&(current.expectedDimensionRef===null||dimensionRef===current.expectedDimensionRef)&&event.synchronized&&['rules','world','player','position','inventory'].every(key=>event.synchronized[/** @type {keyof ReadyEvent['synchronized']} */(key)]===true);
      const restoreTimer=()=>{if(connectionCurrent(current)&&['connecting','synchronizing'].includes(snapshot.state))armSynchronization(current,current.transitionRevision);};
      if(!eligible())return;
      const firstNow=clock.nowMonoMs();
      if(!eligible())return;
      if(!Number.isFinite(firstNow)||firstNow<0){isolate('invalidClock');return;}
      if(deadline===null||firstNow>=deadline){disconnect('synchronizationTimeout');return;}
      if(!cancelActiveTimer(current)){if(connectionCurrent(current))isolate('timerCleanupFailed');return;}
      if(!eligible()){restoreTimer();return;}
      const checkedNow=clock.nowMonoMs();
      if(!eligible()){restoreTimer();return;}
      if(!Number.isFinite(checkedNow)||checkedNow<firstNow){isolate('invalidClock');return;}
      if(checkedNow>=deadline){disconnect('synchronizationTimeout');return;}
      current.synchronizationDeadline=null;current.transitionRevision++;
      update({state:'ready',dimensionRef:event.dimensionRef});emit('ready','synchronized');
    };
    /** @type {()=>void} */
    let finishConstruction=()=>{};
    const constructed=new Promise(/** @param {(value?:void)=>void} resolve */ resolve=>{finishConstruction=resolve;});
    /** @type {Promise<void>|null} */let closePromise=null;
    /** @param {number} deadlineMonoMs */
    function requestClose(deadlineMonoMs) {
      if(closePromise)return closePromise;
      current.cleanupDeadlineMonoMs??=deadlineMonoMs;
      closePromise=constructed.then(async()=>{
        try{await current.connection?.close(current.cleanupDeadlineMonoMs??deadlineMonoMs);}catch(error){current.cleanupIssues.push(error);}
        if(current.cleanupIssues.length)throw new AggregateError([...current.cleanupIssues],'会话资源未完整释放。');
      });
      void closePromise.catch(()=>{});
      return closePromise;
    }
    resources.register(current.identity,()=>requestClose(current.cleanupDeadlineMonoMs??lockCleanupDeadline()),current.identity);
    try {
      current.connection=driver.createConnection({context,sessionPort:connectionSessionPort(current),initialDimensionEpoch:snapshot.dimensionEpoch,initialExecutionGeneration:snapshot.executionGeneration,onReady,onDisconnect,getCleanupDeadlineMonoMs:()=>current.cleanupDeadlineMonoMs,deferCloseOnAbort:true});
      finishConstruction();
      if(controller.signal.aborted||closingRequested||isClosedOrIsolated()) return {status:'rejected',reason:'connectionInvalidated'};
      if(!armSynchronization(current,current.transitionRevision,'connectTimeout'))return {status:'rejected',reason:'connectionInvalidated'};
      if(controller.signal.aborted||closingRequested||isClosedOrIsolated()){cancelActiveTimer(current);return {status:'rejected',reason:'connectionInvalidated'};}
      emit('connecting','accepted');
      if(controller.signal.aborted||closingRequested||isClosedOrIsolated()) return {status:'rejected',reason:'connectionInvalidated'};
      Promise.resolve(current.connection.start()).catch(()=>{if(active===current) disconnect('connectFailed');});
      return {status:'accepted',reason:'connecting'};
    } catch { finishConstruction();disconnect('connectFailed');return {status:'rejected',reason:'connectFailed'}; }
  }
  /** @param {NonNullable<typeof active>} current */
  function connectionCurrent(current) {
    return active===current&&snapshot.epoch===current.epoch&&!current.controller.signal.aborted&&!closingRequested&&!disposing&&!snapshot.isolated&&['connecting','synchronizing','waitingRespawn','ready'].includes(snapshot.state);
  }
  /** @param {NonNullable<typeof active>} current @param {number} revision */
  function transitionCurrent(current,revision) {return connectionCurrent(current)&&current.transitionRevision===revision;}
  /** @param {NonNullable<typeof active>} current @returns {ConnectionSessionScope|null} */
  function readConnection(current) {
    if(!connectionCurrent(current))return null;
    if(connectionSnapshot!==snapshot||connectionScope?.configurationEpoch!==current.configurationEpoch){
      connectionSnapshot=snapshot;connectionScope=Object.freeze({...snapshot,configurationEpoch:current.configurationEpoch});
    }
    return connectionScope;
  }
  /** @param {NonNullable<typeof active>} current @param {()=>void} cancel */
  function releaseStaleTimer(current,cancel) {
    try {
      const result=/** @type {unknown} */(cancel());
      if(result&&(typeof result==='object'||typeof result==='function')&&typeof /** @type {any} */(result).then==='function') {
        void Promise.resolve(result).catch(()=>{});throw new TypeError('会话计时器必须同步释放。');
      }
      return true;
    }catch(error){current.cleanupIssues.push(error);if(connectionCurrent(current))isolate('timerCleanupFailed');return false;}
  }
  /** @param {NonNullable<typeof active>} current @param {number} revision @param {string} [reason] */
  function armSynchronization(current,revision,reason='synchronizationTimeout') {
    if(!transitionCurrent(current,revision)||snapshot.state==='waitingRespawn')return false;
    const now=clock.nowMonoMs();
    if(!transitionCurrent(current,revision))return false;
    if(!Number.isFinite(now)||now<0){isolate('invalidClock');return false;}
    if(current.synchronizationDeadline===null) {
      const deadline=now+connectTimeoutMs;
      if(!Number.isFinite(deadline)){isolate('invalidClock');return false;}
      current.synchronizationDeadline=deadline;
    }
    const deadline=current.synchronizationDeadline;
    if(now>=deadline){disconnect(reason);return false;}
    if(current.timerToken!==null)return true;
    const token=Object.freeze({});current.timerToken=token;
    let cancel;
    try {
      cancel=clock.scheduleAt(deadline,()=>{
        if(!connectionCurrent(current)||current.timerToken!==token||current.synchronizationDeadline!==deadline||!['connecting','synchronizing'].includes(snapshot.state))return;
        disconnect(reason);
      });
      if(typeof cancel!=='function')throw new TypeError('会话计时器缺少同步释放端口。');
    }catch(error) {
      current.cleanupIssues.push(error);
      if(connectionCurrent(current))isolate('timerSetupFailed');
      return false;
    }
    if(!connectionCurrent(current)||current.timerToken!==token||current.synchronizationDeadline!==deadline||!['connecting','synchronizing'].includes(snapshot.state)) {
      releaseStaleTimer(current,cancel);return false;
    }
    current.cancelTimer=cancel;
    const checkedNow=clock.nowMonoMs();
    if(!connectionCurrent(current)||current.timerToken!==token)return false;
    if(!Number.isFinite(checkedNow)||checkedNow<now){isolate('invalidClock');return false;}
    if(checkedNow>=deadline){disconnect(reason);return false;}
    return transitionCurrent(current,revision);
  }
  /** @param {NonNullable<typeof active>} current @param {string} reason @param {{dimensionRef:string|null,advanceDimension?:boolean,invalidateExecution?:boolean}} change */
  function synchronize(current,reason,{dimensionRef,advanceDimension=false,invalidateExecution=true}) {
    if(!connectionCurrent(current))return null;
    const revision=++current.transitionRevision;
    current.expectedDimensionRef=dimensionRef;
    update({state:'synchronizing',dimensionRef:null,dimensionEpoch:snapshot.dimensionEpoch+(advanceDimension?1:0)});
    if(invalidateExecution)invalidate(reason);
    if(!transitionCurrent(current,revision)||!armSynchronization(current,revision))return null;
    emit('synchronizing',reason);
    return transitionCurrent(current,revision)?readConnection(current):null;
  }
  /** @param {NonNullable<typeof active>} current @param {{configurationEpoch:number,initial:boolean}} event */
  function beginConfiguration(current,event) {
    if(!connectionCurrent(current)||!event||!Number.isSafeInteger(event.configurationEpoch)||event.configurationEpoch<1||event.initial!==(event.configurationEpoch===1))return null;
    if(event.configurationEpoch===current.configurationEpoch)return readConnection(current);
    if(event.configurationEpoch!==current.configurationEpoch+1)return null;
    current.configurationEpoch=event.configurationEpoch;current.worldBound=false;clearDeath(current);
    return synchronize(current,'configuration',{dimensionRef:null,advanceDimension:!event.initial,invalidateExecution:!event.initial});
  }
  /** @param {NonNullable<typeof active>} current @param {string} dimensionRef */
  function bindWorld(current,dimensionRef) {
    if(!connectionCurrent(current)||current.configurationEpoch<1||!['connecting','synchronizing'].includes(snapshot.state)||typeof dimensionRef!=='string'||!dimensionRef)return null;
    if(current.worldBound)return current.expectedDimensionRef===dimensionRef?readConnection(current):null;
    current.worldBound=true;
    return synchronize(current,'worldBound',{dimensionRef,invalidateExecution:false});
  }
  /** @param {NonNullable<typeof active>} current @param {string} dimensionRef @param {'respawn'|'dimensionChange'} reason */
  function rebuildWorld(current,dimensionRef,reason) {
    if(!connectionCurrent(current)||typeof dimensionRef!=='string'||!dimensionRef||!['respawn','dimensionChange'].includes(reason))return null;
    current.worldBound=true;clearDeath(current);
    return synchronize(current,reason,{dimensionRef,advanceDimension:true});
  }
  /** @param {NonNullable<typeof active>} current */
  function clearDeath(current) {
    const death=current.death;current.death=null;death?.controller.abort();
  }
  /** @param {NonNullable<typeof active>} current */
  function awaitRespawn(current) {
    if(!connectionCurrent(current))return null;
    if(current.death)return readConnection(current);
    const wasReady=snapshot.state==='ready',revision=++current.transitionRevision;
    if(wasReady)current.synchronizationDeadline=null;
    current.death={phase:'waiting',controller:new AbortController(),request:null};
    update({state:'waitingRespawn',dimensionRef:null});invalidate('death');
    if(!transitionCurrent(current,revision))return null;
    if(!cancelActiveTimer(current)){if(connectionCurrent(current))isolate('timerCleanupFailed');return null;}
    if(!transitionCurrent(current,revision))return null;
    emit('waitingRespawn','death');
    return transitionCurrent(current,revision)?readConnection(current):null;
  }
  /** @param {NonNullable<typeof active>} current */
  function beginRespawnRequest(current) {
    if(!connectionCurrent(current))return null;
    if(current.death?.phase==='submitted'&&snapshot.state==='synchronizing')return armSynchronization(current,current.transitionRevision)?readConnection(current):null;
    if(snapshot.state!=='waitingRespawn'||!current.death)return null;
    current.death.phase='submitted';current.death.request=null;
    return synchronize(current,'respawnRequested',{dimensionRef:null,invalidateExecution:false});
  }
  function respawn() {
    if(snapshot.state==='disposed'||snapshot.isolated)return {status:'rejected',reason:snapshot.isolated?'isolated':'disposed'};
    const current=active,death=current?.death;
    if(!current||!connectionCurrent(current)||!death)return {status:'not_applicable',reason:'notWaitingRespawn'};
    if(death.phase!=='waiting')return {status:'accepted',reason:'alreadyRequested'};
    if(!current.connection?.requestRespawn)return {status:'rejected',reason:'respawnUnavailable'};
    death.phase='pending';
    const isCurrent=()=>{
      if(!connectionCurrent(current)||current.death!==death||death.phase!=='pending'||snapshot.state!=='waitingRespawn')return false;
      if(current.synchronizationDeadline!==null){
        let time;try{time=clock.nowMonoMs();}catch{isolate('invalidClock');return false;}
        if(!Number.isFinite(time)||time<0){isolate('invalidClock');return false;}
        if(time>=current.synchronizationDeadline){disconnect('synchronizationTimeout');return false;}
      }
      return connectionCurrent(current)&&current.death===death&&death.phase==='pending';
    };
    if(!isCurrent())return {status:'rejected',reason:'connectionInvalidated'};
    /** @param {import('../contracts/connection.js').RespawnWrite} result */
    const finish=result=>{
      if(!isCurrent())return;
      if(result==='notWritten'){death.phase='waiting';death.request=null;}
      else beginRespawnRequest(current);
    };
    try {
      const signal=AbortSignal.any([current.controller.signal,death.controller.signal]);
      const request=Object.freeze({signal,isCurrent});death.request=request;
      void Promise.resolve(current.connection.requestRespawn(request)).then(finish,()=>finish('uncertain'))
        .catch(()=>{if(connectionCurrent(current))disconnect('respawnFailed');});
    } catch {finish('uncertain');}
    return {status:'accepted',reason:'respawnRequested'};
  }
  /** @param {NonNullable<typeof active>} current */
  function correctConnectionPosition(current) {
    if(!connectionCurrent(current))return null;
    const revision=++current.transitionRevision;
    invalidate('positionCorrection');
    if(!transitionCurrent(current,revision))return null;
    if(['connecting','synchronizing'].includes(snapshot.state)&&!armSynchronization(current,revision))return null;
    emit('positionCorrection','invalidated');
    return transitionCurrent(current,revision)?readConnection(current):null;
  }
  /** @param {NonNullable<typeof active>} current @returns {ConnectionSessionPort} */
  function connectionSessionPort(current) {
    return Object.freeze({
      read:()=>readConnection(current),
      beginConfiguration:event=>beginConfiguration(current,event),
      bindWorld:dimensionRef=>bindWorld(current,dimensionRef),
      rebuildWorld:(dimensionRef,reason)=>rebuildWorld(current,dimensionRef,reason),
      awaitRespawn:()=>awaitRespawn(current),
      beginRespawnRequest:()=>beginRespawnRequest(current),
      qualifyRespawn:(request,consume)=>{
        const death=current.death;
        if(!death||death.request!==request||!connectionCurrent(current)||!request.isCurrent()||death.request!==request)return false;
        if(consume)death.request=null;
        return true;
      },
      correctPosition:()=>correctConnectionPosition(current),
      invalidateClientPosition:()=>correctConnectionPosition(current),
    });
  }
  /** @param {string} dimensionRef @param {'respawn'|'dimensionChange'} reason */
  function changeDimension(dimensionRef,reason) {return active!==null&&rebuildWorld(active,dimensionRef,reason)!==null;}
  /** @param {'death'|'configuration'} reason */
  function pauseSynchronization(reason) {
    if(!active)return false;
    return (reason==='death'?awaitRespawn(active):beginConfiguration(active,{configurationEpoch:active.configurationEpoch+1,initial:active.configurationEpoch===0}))!==null;
  }
  function correctPosition() {return active!==null&&correctConnectionPosition(active)!==null;}
  function replaceExecution() {
    if(snapshot.state!=='ready'||snapshot.isolated||!active) throw new Error('会话未就绪。');
    active.transitionRevision++;invalidate('executionReplaced');
  }
  /** @param {(snapshot:SessionSnapshot,reason:string)=>void} listener */
  function subscribeInvalidation(listener) {invalidationListeners.add(listener);return ()=>{invalidationListeners.delete(listener);};}
  /** @param {()=>unknown} disposer @param {object} [resourceIdentity] */
  function registerConnectionResource(disposer,resourceIdentity) {
    if(!active||closingRequested||disposing||snapshot.isolated)throw new Error('连接不能登记新资源。');
    return resources.register(active.identity,disposer,resourceIdentity);
  }
  function dispose() {
    if(disposing) return disposing;
    /** @type {(value:import('./resourceScope.js').ScopeResult)=>void} */
    let finish=()=>{};
    const promise=new Promise(/** @param {(value:import('./resourceScope.js').ScopeResult)=>void} resolve */ resolve=>{finish=resolve;});
    disposing=promise;
    update({state:'disposed',dimensionRef:null});
    let deadlineMonoMs;
    try{deadlineMonoMs=lockCleanupDeadline();}
    catch{
      failClockCleanup('cleanupClockFailed').then(result=>{invalidationListeners.clear();emit('disposed','cleanupClockFailed');finish(result);});
      return disposing;
    }
    if(clockFailureCleanup){clockFailureCleanup.then(result=>{invalidationListeners.clear();emit('disposed','cleanupClockFailed');finish(result);});return disposing;}
    if(active) disconnect('disposed');else invalidate('disposed');
    resources.dispose({deadlineMonoMs}).then(result=>{
      invalidationListeners.clear();
      if(result.status==='timeout'||result.pending.length||result.issues.length) isolate('disposeIncomplete');
      emit('disposed','disposed');finish(result);
    });
    return promise;
  }
  return Object.freeze({connect,inspect:()=>snapshot,disconnect,respawn,dispose,isolate,changeDimension,pauseSynchronization,correctPosition,replaceExecution,subscribeInvalidation,subscribeEvents,registerConnectionResource,whenClosed:()=>closing});
}
