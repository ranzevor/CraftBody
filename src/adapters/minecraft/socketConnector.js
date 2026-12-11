import { lookup as lookupHost } from 'node:dns/promises';
import { isIP, Socket } from 'node:net';

/** @typedef {{once:(event:string,listener:(...args:any[])=>void)=>unknown,on:(event:string,listener:(...args:any[])=>void)=>unknown,off:(event:string,listener:(...args:any[])=>void)=>unknown,connect:(options:{host:string,port:number,family:number})=>unknown,end:()=>unknown,destroy:()=>unknown}} OwnedSocket */
/** @typedef {{setSocket:(socket:OwnedSocket)=>unknown}} SocketClient */
/** @typedef {{status:'closed'|'timeout',reason:string|null,socketClosed:boolean}} CloseResult */
/** @typedef {'idle'|'resolving'|'connecting'|'connected'|'closing'|'closed'} ConnectorState */
/** @param {{context:import('../../contracts/kernel.js').LifecycleContext,host:string,port:number,cleanupTimeoutMs:number,isCurrent:()=>boolean,lookup?:(host:string)=>Promise<{address:string,family:number}>,createSocket?:()=>OwnedSocket,onFailure?:(reason:string,error?:unknown)=>unknown,onDisconnected?:(reason:string|null)=>unknown}} options */
export function createSocketConnector({context,host,port,cleanupTimeoutMs,isCurrent,lookup=lookupHost,createSocket=()=>new Socket({allowHalfOpen:false}),onFailure=()=>{},onDisconnected=()=>{}}) {
  const clock=context.clock;
  if(!context.sessionRef||!context.contextRef||!host||host!==host.trim()||!Number.isInteger(port)||port<1||port>65535||!Number.isFinite(context.deadlineMonoMs)||!Number.isFinite(cleanupTimeoutMs)||cleanupTimeoutMs<=0) throw new TypeError('连接装配参数无效。');
  /** @type {ConnectorState} */
  let state='idle';
  /** @type {OwnedSocket|null} */
  let socket=null;
  /** @type {SocketClient|null} */
  let client=null;
  /** @type {string|null} */
  let failure=null;
  let pendingConnectWork=0;
  let revoked=false;
  let constructing=false;
  let socketClosed=false;
  let destroyRequested=false;
  let disconnected=false;
  let settled=false;
  let closeExpired=false;
  let cleanupFailed=false;
  let notifyingFailure=false;
  let checkingClose=false;
  let portDepth=0;
  let setupDepth=0;
  let abortListening=false;
  let connectListening=false;
  let closeListening=false;
  let errorListening=false;
  /** @type {Set<string>} */
  const releasing=new Set();
  /** @type {number|null} */
  let closeDeadline=null;
  /** @type {(()=>void)|null} */
  let cancelConnectTimer=null;
  /** @type {(()=>void)|null} */
  let cancelCloseTimer=null;
  /** @type {Promise<Readonly<CloseResult>>|null} */
  let closing=null;
  /** @type {(result:Readonly<CloseResult>)=>void} */
  let resolveClose=()=>{};
  /** @param {()=>unknown} callback */
  function notify(callback) {try {Promise.resolve(callback()).catch(()=>{});} catch {}}
  /** @template T @param {()=>T} callback @returns {T} */
  function callPort(callback) {portDepth++;try {return callback();} finally {portDepth--;}}
  /** @param {string} reason @param {unknown} [error] */
  function report(reason,error) {
    failure??=reason;
    if(notifyingFailure||settled)return;
    notifyingFailure=true;
    try {notify(()=>onFailure(reason,error));} finally {notifyingFailure=false;}
  }
  /** @param {unknown} error */
  function cleanupError(error) {cleanupFailed=true;report('socketCleanupFailed',error);}
  /** @param {string} key @param {()=>unknown} callback @param {string} [reason] */
  function cleanupPort(key,callback,reason='socketCleanupFailed') {
    if(releasing.has(key))return false;
    releasing.add(key);
    try {
      const result=callPort(callback);
      if(result!==null&&(typeof result==='object'||typeof result==='function')&&typeof /** @type {any} */(result).then==='function') {
        void Promise.resolve(result).catch(()=>{});
        throw new TypeError('Socket清理端口必须同步完成。');
      }
      return true;
    } catch(error) {cleanupFailed=true;report(reason,error);return false;}
    finally {releasing.delete(key);}
  }
  function current() {
    try {
      if(revoked||closing||context.signal.aborted||clock.nowMonoMs()>=context.deadlineMonoMs)return false;
      return isCurrent()===true&&!revoked&&!closing&&!context.signal.aborted&&clock.nowMonoMs()<context.deadlineMonoMs;
    } catch {return false;}
  }
  function releaseConnectTimer() {
    const cancel=cancelConnectTimer;
    if(cancel&&cleanupPort('connectTimer',cancel))cancelConnectTimer=null;
  }
  function revoke() {
    if(revoked)return;revoked=true;
    releaseConnectTimer();
  }
  function releaseCloseTimer() {
    const cancel=cancelCloseTimer;
    if(cancel&&cleanupPort('closeTimer',cancel))cancelCloseTimer=null;
  }
  function releaseAbort() {
    if(abortListening&&cleanupPort('abort',()=>context.signal.removeEventListener('abort',onAbort)))abortListening=false;
  }
  function detach() {
    releaseConnectTimer();releaseCloseTimer();releaseAbort();
    if(connectListening&&cleanupPort('connectListener',()=>socket?.off('connect',onConnect)))connectListening=false;
    if(socketClosed||socket===null) {
      if(closeListening&&cleanupPort('closeListener',()=>socket?.off('close',onClose)))closeListening=false;
      if(errorListening&&cleanupPort('errorListener',()=>socket?.off('error',onError)))errorListening=false;
    }
  }
  function announceDisconnect() {
    if(disconnected||pendingConnectWork!==0||constructing||(socket!==null&&!socketClosed))return;
    disconnected=true;notify(()=>onDisconnected(failure));
  }
  function expired() {
    if(closeExpired)return true;
    try {
      if(closeDeadline!==null) {
        const time=callPort(()=>clock.nowMonoMs());
        if(!Number.isFinite(time)||time<0)throw new RangeError('单调时钟值无效。');
        if(time>=closeDeadline)closeExpired=true;
      }
    } catch(error) {cleanupFailed=true;report('socketClockFailed',error);}
    return closeExpired;
  }
  function destroy() {
    if(!socket||socketClosed||destroyRequested)return;
    destroyRequested=true;
    if(!cleanupPort('destroy',()=>socket?.destroy(),'socketDestroyFailed'))destroyRequested=false;
  }
  /** @param {'closed'|'timeout'} status */
  function finish(status) {
    if(settled)return;
    settled=true;state='closed';
    resolveClose(Object.freeze({status,reason:status==='timeout'?(closeExpired?'socketCloseExpired':failure??'socketCleanupFailed'):failure,socketClosed:socket===null||socketClosed}));
    announceDisconnect();
  }
  function checkClose() {
    if(!closing||checkingClose||setupDepth||portDepth||constructing)return;
    checkingClose=true;
    try {
      if(settled) {if(cleanupFailed)destroy();detach();announceDisconnect();return;}
      if(expired()||cleanupFailed) {
        destroy();detach();finish('timeout');return;
      }
      if(pendingConnectWork!==0||(socket!==null&&!socketClosed))return;
      detach();
      // 取消端口可以推进时钟；全部释放后仍须处于首个期限内。
      if(expired()||cleanupFailed)finish('timeout');else finish('closed');
    } finally {checkingClose=false;}
  }
  /** @param {number} [deadlineMonoMs] @returns {Promise<Readonly<CloseResult>>} */
  function close(deadlineMonoMs) {
    if(closing) {checkClose();return closing;}
    if(deadlineMonoMs!==undefined&&(!Number.isFinite(deadlineMonoMs)||deadlineMonoMs<0))throw new TypeError('关闭期限无效。');
    closing=new Promise(resolve=>{resolveClose=resolve;});
    state='closing';setupDepth++;
    try {
      if(deadlineMonoMs===undefined) {
        try {
          const now=callPort(()=>clock.nowMonoMs());
          if(!Number.isFinite(now)||now<0)throw new RangeError('单调时钟值无效。');
          closeDeadline=now+cleanupTimeoutMs;
          if(!Number.isFinite(closeDeadline))throw new RangeError('关闭期限无效。');
        } catch(error) {cleanupFailed=true;report('socketClockFailed',error);}
      } else closeDeadline=deadlineMonoMs;
      releaseConnectTimer();releaseAbort();
    } finally {setupDepth--;}
    checkClose();
    if(settled)return closing;
    setupDepth++;
    try {
      if(!expired()&&!cleanupFailed&&closeDeadline!==null) {
        const cancel=callPort(()=>clock.scheduleAt(/** @type {number} */(closeDeadline),()=>{closeExpired=true;checkClose();}));
        if(typeof cancel!=='function')throw new TypeError('关闭计时端口无效。');
        cancelCloseTimer=cancel;
        if(!expired()&&!cleanupFailed&&socket&&!socketClosed) {
          if(!cleanupPort('end',()=>socket?.end(),'socketEndFailed'))destroy();
        }
      }
    } catch(error) {cleanupError(error);}
    finally {setupDepth--;}
    checkClose();
    return closing;
  }
  /** @param {string} reason @param {unknown} [error] */
  function fail(reason,error) {
    if(settled)return;
    if(notifyingFailure) {failure??=reason;return;}
    report(reason,error);
    // 同步失败通知允许会话先锁定统一关闭期限。
    void close();
  }
  function onAbort() {if(!revoked||closing)fail('cancelled');}
  function onConnect() {
    if(!current()) {if(revoked&&!closing)return;if(!closing)fail('staleConnection');destroy();checkClose();return;}
    state='connected';releaseConnectTimer();
    if(cleanupFailed) {fail('socketCleanupFailed');destroy();}
    checkClose();
  }
  function onClose() {
    socketClosed=true;
    if(!closing)void close();
    checkClose();
  }
  /** @param {unknown} error */
  function onError(error) {fail('socketError',error);destroy();checkClose();}
  /** @param {SocketClient} target */
  async function construct(target) {
    try {
      if(!current()) {if(!revoked&&!closing&&!settled)fail('staleConnection');return;}
      const family=isIP(host);
      const address=family?{address:host,family}:await lookup(host);
      if(!current()) {if(!revoked&&!closing&&!settled)fail('staleConnection');return;}
      if(isIP(address.address)!==address.family||![4,6].includes(address.family))throw new TypeError('地址解析结果无效。');
      constructing=true;
      try {socket=callPort(createSocket);} finally {constructing=false;}
      errorListening=true;callPort(()=>socket?.on('error',onError));
      closeListening=true;callPort(()=>socket?.once('close',onClose));
      connectListening=true;callPort(()=>socket?.once('connect',onConnect));
      if(!current()) {if(revoked&&!closing)return;if(!closing&&!settled)fail('staleConnection');destroy();return;}
      callPort(()=>target.setSocket(/** @type {OwnedSocket} */(socket)));
      if(!current()) {if(revoked&&!closing)return;if(!closing&&!settled)fail('staleConnection');destroy();return;}
      state='connecting';
      callPort(()=>socket?.connect({host:address.address,port,family:address.family}));
    } catch(error) {
      if(revoked&&!closing)return;
      if(!closing&&!settled)fail('connectionFailed',error);
      destroy();
    }
  }
  function completeConnectWork() {pendingConnectWork=0;checkClose();}
  /** @param {SocketClient} target */
  function connect(target) {
    if(client||state!=='idle')return Object.freeze({status:'rejected',reason:'alreadyStarted'});
    if(!current())return Object.freeze({status:'rejected',reason:'invalidLifecycle'});
    if(typeof target?.setSocket!=='function')throw new TypeError('协议连接端口无效。');
    client=target;state='resolving';pendingConnectWork=1;
    // 排队微任务与实际 DNS/构造 Promise 均属于未完成连接工作。
    queueMicrotask(()=>{construct(target).then(completeConnectWork,error=>{fail('connectionFailed',error);completeConnectWork();});});
    setupDepth++;
    try {
      abortListening=true;
      try {callPort(()=>context.signal.addEventListener('abort',onAbort,{once:true}));}
      finally {abortListening=true;}
      if(!revoked&&!closing) {
        const cancel=callPort(()=>clock.scheduleAt(context.deadlineMonoMs,()=>{if(!revoked)fail('connectionExpired');}));
        if(typeof cancel!=='function')throw new TypeError('连接计时端口无效。');
        cancelConnectTimer=cancel;
      }
    } catch(error) {fail('connectionFailed',error);}
    finally {setupDepth--;}
    if(revoked||closing)releaseConnectTimer();
    checkClose();
    return Object.freeze({status:'accepted',reason:'starting'});
  }
  return Object.freeze({connect,revoke,close,inspect:()=>Object.freeze({state,failure,revoked,socketCreated:socket!==null,socketClosed,pendingConnectWork})});
}
