import { Buffer } from 'node:buffer';
import { types } from 'node:util';

/** @typedef {import('../../contracts/kernel.js').ClockPort} ClockPort */
/** @typedef {{on:(event:string,listener:(...args:any[])=>void)=>unknown,off:(event:string,listener:(...args:any[])=>void)=>unknown,write:(frame:Buffer,callback:(error?:Error|null)=>void)=>boolean}} SenderSocket */
/** @typedef {Readonly<{status:'accepted',backpressured:boolean}>} WriteAcceptance */
/** @typedef {Readonly<WriteAcceptance & {commitResult:unknown}>} SendAcceptance */
/** @typedef {Readonly<{status:'closed'|'failed',reason:string,error:OrderedPacketSenderError|null}>} SenderTerminal */
/** @typedef {{body:Buffer,byteLength:number,signal:AbortSignal,deadlineMonoMs:number,commit:(writeNow:()=>WriteAcceptance)=>unknown,done:boolean,writeAttempted:boolean,resolve:(value:SendAcceptance)=>void,reject:(error:OrderedPacketSenderError)=>void,cancelTimer:()=>void,removeAbort:()=>void}} Entry */

export const orderedSenderLimits=Object.freeze({maxBodyBytes:2097151,maxQueuedOperations:128,maxQueuedBytes:4194304,maxFrameBytes:2097154,maxPendingWriteOperations:128,maxPendingWriteBytes:4194304,maxFormatRetries:8});
/** @type {WeakMap<object,boolean>} */ const writeAttempts=new WeakMap();

/** 仅返回本发送器签发的写入函数、收据或失败所对应的实际 Socket 调用事实。 @param {unknown} value */
export function readOrderedWriteAttempt(value) {
  if(!value||typeof value!=='object'&&typeof value!=='function'||types.isProxy(value))return null;
  return writeAttempts.get(value)??null;
}

export class OrderedPacketSenderError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code,message,cause) {super(message,{cause});this.name='OrderedPacketSenderError';this.code=code;}
}

/** 每个请求取得独立失败，防止共享终止错误混用不同请求的写入状态。
 * @param {unknown} error @param {boolean} attempted */
function writeAttemptFailure(error,attempted) {
  const original=error instanceof OrderedPacketSenderError?error:new OrderedPacketSenderError('writeFailed','实际写入未完成。',error);
  const failure=new OrderedPacketSenderError(original.code,original.message,original.cause);
  writeAttempts.set(failure,attempted);return failure;
}

/** @param {unknown} value */
function isThenable(value) {return value!==null&&(typeof value==='object'||typeof value==='function')&&typeof /** @type {{then?:unknown}} */(value).then==='function';}

/** @param {Buffer} value @param {number} maximum */
function snapshotBytes(value,maximum) {
  if(types.isProxy(value)||!Buffer.isBuffer(value)||!ArrayBuffer.isView(value))throw new TypeError('发送字节必须为真实Buffer。');
  const length=Reflect.get(Uint8Array.prototype,'length',value);
  if(!length||length>maximum)throw new RangeError('发送字节长度不在当前预算内。');
  const bytes=Buffer.alloc(length);Reflect.apply(Uint8Array.prototype.set,bytes,[value]);
  return {bytes,length};
}

/**
 * Socket生命周期归连接端口；此组件只提交有序字节并核验本组件的回收。
 * commit中的writeNow只在该同步调用内有效，发送资格在此调用内最终消费。
 * @param {{socket:SenderSocket,clock:ClockPort,signal:AbortSignal,isCurrent:()=>boolean,isConnected:()=>boolean,encode:(body:Buffer)=>Buffer|Promise<Buffer>,onFailure:(error:OrderedPacketSenderError)=>unknown}} options
 */
export function createOrderedPacketSender({socket,clock,signal,isCurrent,isConnected,encode,onFailure}) {
  const writeSocket=socket?.write;const onSocket=socket?.on;const offSocket=socket?.off;
  if(!socket||[onSocket,offSocket,writeSocket,clock?.nowMonoMs,clock?.scheduleAt,isCurrent,isConnected,encode,onFailure].some(port=>typeof port!=='function')||!(signal instanceof AbortSignal))throw new TypeError('有序发送需要Socket、时钟、连接资格和编码端口。');
  /** @type {Entry[]} */const queue=[];
  /** @type {Map<number,number>} */const pendingWrites=new Map();
  /** @type {Set<()=>void>} */const wakeWaiters=new Set();
  /** @type {unknown[]} */const cleanupErrors=[];
  /** @type {Entry|null} */let activeEntry=null;
  /** @type {SenderTerminal|null} */let terminal=null;
  let queuedBytes=0;let activeBodyBytes=0;let preparedFrameBytes=0;let pendingWriteBytes=0;
  let processing=false;let scheduled=false;let encodingCount=0;let backpressured=false;
  let socketClosed=false;let listenersAttached=false;let formatRevision=0;let formatUpdating=false;let writeSerial=0;let drainRevision=0;
  let lastNow=-Infinity;
  /** @type {Promise<ReturnType<typeof inspect>>|null} */let settling=null;
  let settleDeadline=Infinity;let settleFinished=false;let settleTimerInstalling=false;let settleChecking=false;let settleTimerFired=false;let cancelSettleTimer=()=>{};
  /** @type {(value:ReturnType<typeof inspect>)=>void} */let resolveSettle=()=>{};
  /** @type {(error:OrderedPacketSenderError)=>void} */let rejectSettle=()=>{};

  function inspect() {return Object.freeze({queuedCount:queue.length,queuedBytes,encodingCount,activeBodyBytes,preparedFrameBytes,pendingWriteCount:pendingWrites.size,pendingWriteBytes,backpressured,formatRevision,formatUpdating,processing,scheduled,socketClosed,cleanupErrorCount:cleanupErrors.length,terminal});}
  function wake() {for(const waiter of [...wakeWaiters]){wakeWaiters.delete(waiter);waiter();}}
  /** @param {()=>unknown} release */
  function releaseCleanup(release) {
    try{const result=release();if(isThenable(result)){void Promise.resolve(result).catch(()=>{});return new OrderedPacketSenderError('asynchronousCleanup','发送资源必须同步释放。');}return null;}
    catch(error){return new OrderedPacketSenderError('cleanupFailed','发送资源释放失败。',error);}
  }
  function detach() {
    if(!listenersAttached)return;listenersAttached=false;
    for(const [event,listener] of /** @type {[string,(...args:any[])=>void][]} */([['drain',onDrain],['error',onSocketError],['close',onSocketClose]])){const error=releaseCleanup(()=>Reflect.apply(offSocket,socket,[event,listener]));if(error)cleanupErrors.push(error);}
  }
  function now() {
    const value=clock.nowMonoMs();
    if(!Number.isFinite(value)||value<0||value<lastNow)throw new OrderedPacketSenderError('invalidClock','发送时钟必须为非负且不倒退的单调时刻。');
    lastNow=value;return value;
  }
  /** @param {Entry} entry */
  function cleanupEntry(entry) {
    /** @type {unknown[]} */const errors=[];
    const timerError=releaseCleanup(entry.cancelTimer);if(timerError)errors.push(timerError);
    const abortError=releaseCleanup(entry.removeAbort);if(abortError)errors.push(abortError);
    if(!errors.length)return null;
    cleanupErrors.push(...errors);return new OrderedPacketSenderError('requestCleanupFailed','待发送请求的计时器或取消监听未完整释放。',Object.freeze(errors));
  }
  /** @param {Entry} entry @param {OrderedPacketSenderError} error */
  function rejectEntry(entry,error) {
    if(entry.done)return;entry.done=true;
    if(entry.writeAttempted&&error.code!=='writeUncertain')error=new OrderedPacketSenderError('writeUncertain','当前请求已经进入Socket写入，结果未完成确认，不能重放。',error);
    const index=queue.indexOf(entry);if(index>=0){queue.splice(index,1);queuedBytes-=entry.byteLength;}
    const cleanupError=cleanupEntry(entry);entry.reject(writeAttemptFailure(error,entry.writeAttempted));wake();
    if(error.code==='writeUncertain'&&!terminal)fail('writeUncertain','实际Socket写入期间请求资格已失效，效果不能重放。',error);
    else if(cleanupError&&!terminal)fail('requestCleanupFailed','待发送请求的资源清理失败。',cleanupError);
  }
  /** @param {SenderTerminal} result */
  function terminate(result) {
    if(terminal)return terminal;terminal=result;const abortError=releaseCleanup(()=>signal.removeEventListener('abort',onAbort));if(abortError)cleanupErrors.push(abortError);
    const error=result.error??new OrderedPacketSenderError('closed','有序发送已经结束。');
    for(const entry of [...queue])rejectEntry(entry,error);
    if(activeEntry)rejectEntry(activeEntry,error);
    wake();checkSettle();return result;
  }
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  function fail(code,message,cause) {
    const error=new OrderedPacketSenderError(code,message,cause);
    if(!terminal){terminate(Object.freeze({status:'failed',reason:code,error}));try{Promise.resolve(onFailure(error)).catch(()=>{});}catch{}}
    return error;
  }
  /** @param {string} [reason] */
  function stop(reason='closed') {return terminate(Object.freeze({status:'closed',reason,error:null}));}
  function onAbort() {stop('cancelled');}
  /** @param {()=>boolean} callback */
  function predicate(callback) {
    const value=/** @type {unknown} */(callback());
    if(isThenable(value)){void Promise.resolve(value).catch(()=>{});throw new TypeError('连接资格端口必须同步返回布尔值。');}
    if(typeof value!=='boolean')throw new TypeError('连接资格端口必须返回布尔值。');
    return value;
  }
  /** @param {Entry} entry @returns {OrderedPacketSenderError|null} */
  function qualify(entry) {
    if(terminal)return new OrderedPacketSenderError('closed','有序发送已经结束。',terminal.error);
    if(signal.aborted){stop('cancelled');return new OrderedPacketSenderError('closed','当前连接已经取消。');}
    if(entry.done||entry.signal.aborted)return new OrderedPacketSenderError('cancelled','待发送请求已经取消。');
    try {
      const connected=predicate(isConnected);const current=predicate(isCurrent);const time=now();
      if(terminal||signal.aborted)return new OrderedPacketSenderError('closed','核验期间当前连接已经结束。');
      if(!current){stop('staleConnection');return new OrderedPacketSenderError('closed','当前连接代次已经失效。');}
      if(entry.done||entry.signal.aborted)return new OrderedPacketSenderError('cancelled','核验期间请求已经取消。');
      if(!connected)return new OrderedPacketSenderError('notConnected','Socket尚未处于可发送状态。');
      if(time>=entry.deadlineMonoMs)return new OrderedPacketSenderError('expired','待发送请求已经到期。');
      return null;
    }catch(error){return fail('qualificationFailed','发送资格或时钟核验失败。',error);}
  }
  function clearSettleTimer() {const cancel=cancelSettleTimer;cancelSettleTimer=()=>{};const error=releaseCleanup(cancel);if(error)cleanupErrors.push(error);}
  function isSettled() {return !processing&&!scheduled&&encodingCount===0&&pendingWrites.size===0;}
  function checkSettle() {
    if(settleChecking)return;
    settleChecking=true;
    try {
      if(terminal&&isSettled())detach();
      if(!settling||settleFinished||settleTimerInstalling)return;
      const time=now();
      if(time>=settleDeadline){settleFinished=true;clearSettleTimer();rejectSettle(new OrderedPacketSenderError('sendSettleTimeout','有序发送的编码或写回调未在清理期限内收敛。',inspect()));return;}
      if(settleTimerFired){settleFinished=true;clearSettleTimer();rejectSettle(new OrderedPacketSenderError('sendSettleTimerEarly','发送收尾计时器提前触发。'));return;}
      if(isSettled()){detach();settleFinished=true;clearSettleTimer();if(now()>=settleDeadline){rejectSettle(new OrderedPacketSenderError('sendSettleTimeout','发送收尾计时器释放时已到清理期限。',inspect()));return;}if(cleanupErrors.length)rejectSettle(new OrderedPacketSenderError('sendCleanupFailed','发送资源的清理未完整确认。',Object.freeze([...cleanupErrors])));else resolveSettle(inspect());}
    }catch(error){settleFinished=true;clearSettleTimer();rejectSettle(new OrderedPacketSenderError('settleClockFailed','发送收尾计时失败。',error));}
    finally{settleChecking=false;}
  }
  /** @param {number} deadlineMonoMs */
  function settle(deadlineMonoMs) {
    if(settling)return settling;
    if(!terminal)throw new OrderedPacketSenderError('senderStillOpen','等待收尾前必须停止有序发送。');
    if(!Number.isFinite(deadlineMonoMs)||deadlineMonoMs<0)throw new TypeError('发送清理期限必须为非负有限时刻。');
    settleDeadline=deadlineMonoMs;
    settling=new Promise((resolve,reject)=>{resolveSettle=resolve;rejectSettle=reject;});
    checkSettle();
    if(!settleFinished){
      try{
        settleTimerInstalling=true;
        cancelSettleTimer=clock.scheduleAt(deadlineMonoMs,()=>{
          if(settleFinished)return;
          settleTimerFired=true;checkSettle();
        });
        if(typeof cancelSettleTimer!=='function')throw new TypeError('发送收尾计时器缺少释放端口。');
        settleTimerInstalling=false;
        if(settleFinished)clearSettleTimer();else checkSettle();
      }catch(error){settleTimerInstalling=false;settleFinished=true;clearSettleTimer();rejectSettle(new OrderedPacketSenderError('settleTimerFailed','发送收尾计时器建立失败。',error));}
    }
    return settling;
  }
  /** @param {number} writeId @param {Error|null|undefined} error */
  function onWriteComplete(writeId,error) {
    const bytes=pendingWrites.get(writeId);if(bytes===undefined)return;
    pendingWrites.delete(writeId);pendingWriteBytes-=bytes;
    if(error!==undefined&&error!==null)fail('socketWriteFailed','Socket写回调报告失败，已提交效果不能重放。',error);
    wake();schedulePump();checkSettle();
  }
  function onDrain() {drainRevision++;backpressured=false;wake();schedulePump();}
  /** @param {unknown} error */
  function onSocketError(error) {fail('socketWriteFailed','Socket报告发送通道错误。',error);}
  function onSocketClose() {socketClosed=true;backpressured=false;stop('socketClosed');wake();checkSettle();}
  /** @param {number} frameBytes */
  function blocked(frameBytes) {return backpressured||pendingWrites.size>=orderedSenderLimits.maxPendingWriteOperations||pendingWriteBytes+frameBytes>orderedSenderLimits.maxPendingWriteBytes;}
  /** @param {Entry} entry @param {number} frameBytes @returns {Promise<void>} */
  function waitForCapacity(entry,frameBytes) {
    return new Promise(/** @param {(value?:void)=>void} resolve */ resolve=>{wakeWaiters.add(resolve);if(terminal||entry.done||!blocked(frameBytes)){wakeWaiters.delete(resolve);resolve();}});
  }
  /** @param {Entry} entry @param {Buffer} frame @param {number} frameBytes @param {number} revision */
  function commitFrame(entry,frame,frameBytes,revision) {
    let lifetime=true;let called=false;let attempted=false;
    /** @type {OrderedPacketSenderError|null} */let localError=null;
    /** @type {WriteAcceptance|null} */let acceptance=null;
    const writeNow=()=>{
      try {
      if(!lifetime)throw new OrderedPacketSenderError('writeCapabilityExpired','实际写入能力只在当前同步提交中有效。');
      if(called){localError=new OrderedPacketSenderError('duplicateCommit','同一待发送请求只能实际写入一次。');throw localError;}
      called=true;const error=qualify(entry);if(error){localError=error;throw error;}
      if(formatUpdating||revision!==formatRevision){localError=new OrderedPacketSenderError('formatChangedBeforeWrite','最终提交期间消息帧格式已经改变。');throw localError;}
      if(blocked(frameBytes)){localError=new OrderedPacketSenderError('writeCapacityChanged','实际写入前的发送容量已改变。');throw localError;}
      const writeId=++writeSerial;const beforeDrain=drainRevision;
      pendingWrites.set(writeId,frameBytes);pendingWriteBytes+=frameBytes;attempted=true;entry.writeAttempted=true;
      writeAttempts.set(writeNow,true);
      const writable=/** @type {unknown} */(Reflect.apply(writeSocket,socket,[frame,/** @param {Error|null|undefined} error */error=>onWriteComplete(writeId,error)]));
      if(typeof writable!=='boolean'){if(isThenable(writable))void Promise.resolve(writable).catch(()=>{});throw new TypeError('Socket.write必须同步返回背压布尔值。');}
      if(!writable&&drainRevision===beforeDrain)backpressured=true;
      if(terminal||entry.done)throw new OrderedPacketSenderError('closed','实际写入期间发送通道已结束。',terminal?.error);
      acceptance=Object.freeze({status:'accepted',backpressured:!writable});writeAttempts.set(acceptance,true);return acceptance;
      } catch(error) {throw writeAttemptFailure(error,entry.writeAttempted);}
    };
    writeAttempts.set(writeNow,false);
    try {
      let result;try{result=entry.commit(writeNow);}finally{lifetime=false;}
      if(isThenable(result)){void Promise.resolve(result).catch(()=>{});localError=new OrderedPacketSenderError('asynchronousCommit','实际提交回调必须同步完成。');throw localError;}
      if(localError)throw localError;
      if(!called||!acceptance){localError=new OrderedPacketSenderError('notCommitted','提交回调没有完成实际Socket写入。',result);throw localError;}
      if(terminal||entry.done)throw new OrderedPacketSenderError('closed','实际提交后发送通道已经结束。',terminal?.error);
      entry.done=true;const cleanupError=cleanupEntry(entry);
      if(cleanupError||terminal){const error=fail('writeUncertain','实际Socket写入后的请求资源未完整收敛。',cleanupError??inspect().terminal?.error);entry.reject(writeAttemptFailure(error,entry.writeAttempted));}
      else {const receipt=Object.freeze({.../** @type {WriteAcceptance} */(/** @type {unknown} */(acceptance)),commitResult:result});writeAttempts.set(receipt,true);entry.resolve(receipt);}
    }catch(error){
      const failure=attempted?fail('writeUncertain','实际Socket写入后的提交未完整确认，效果不能重放。',error):(localError??new OrderedPacketSenderError('commitRejected','提交回调未接受当前请求。',error));
      rejectEntry(entry,failure);
    }finally{lifetime=false;}
  }
  async function pump() {
    if(processing)return;processing=true;
    try {
      while(!terminal&&queue.length&&!backpressured&&pendingWrites.size<orderedSenderLimits.maxPendingWriteOperations){
        const entry=/** @type {Entry} */(queue.shift());queuedBytes-=entry.byteLength;activeEntry=entry;activeBodyBytes=entry.byteLength;
        let formatRetries=0;
        try {
          while(!terminal&&!entry.done){
            const invalid=qualify(entry);if(invalid){rejectEntry(entry,invalid);break;}
            const revision=formatRevision;encodingCount=1;
            /** @type {Buffer} */let frame;
            try{frame=await encode(entry.body);}catch(error){if(!terminal&&!entry.done)fail('encoderFailed','待发送包的消息帧编码失败。',error);break;}finally{encodingCount=0;checkSettle();}
            if(terminal||entry.done)break;
            let frameBytes;try{const copied=snapshotBytes(frame,orderedSenderLimits.maxFrameBytes);frame=copied.bytes;frameBytes=copied.length;}catch(error){fail('invalidEncodedFrame','编码端口没有返回预算内的消息帧。',error);break;}
            if(revision!==formatRevision){if(++formatRetries>orderedSenderLimits.maxFormatRetries){fail('formatChangeBudget','发送格式连续变更超过单请求重编码预算。');break;}continue;}
            preparedFrameBytes=frameBytes;
            while(!terminal&&!entry.done&&blocked(frameBytes))await waitForCapacity(entry,frameBytes);
            if(terminal||entry.done)break;
            if(revision!==formatRevision){preparedFrameBytes=0;if(++formatRetries>orderedSenderLimits.maxFormatRetries){fail('formatChangeBudget','发送格式连续变更超过单请求重编码预算。');break;}continue;}
            const finalInvalid=qualify(entry);if(finalInvalid){rejectEntry(entry,finalInvalid);break;}
            if(revision!==formatRevision){preparedFrameBytes=0;if(++formatRetries>orderedSenderLimits.maxFormatRetries){fail('formatChangeBudget','发送格式连续变更超过单请求重编码预算。');break;}continue;}
            commitFrame(entry,frame,frameBytes,revision);break;
          }
        }finally{activeEntry=null;activeBodyBytes=0;preparedFrameBytes=0;}
      }
    }catch(error){fail('senderFailed','有序发送处理失败。',error);}
    finally{processing=false;checkSettle();}
  }
  function schedulePump() {
    if(scheduled||processing||terminal||!queue.length||backpressured||pendingWrites.size>=orderedSenderLimits.maxPendingWriteOperations)return;
    scheduled=true;queueMicrotask(()=>{scheduled=false;if(!terminal)void pump();else checkSettle();});
  }
  /** @param {Buffer} body @param {{signal:AbortSignal,deadlineMonoMs:number,commit:(writeNow:()=>WriteAcceptance)=>unknown}} request @returns {Promise<SendAcceptance>} */
  function enqueue(body,request) {
    const invalidRequest=()=>Promise.reject(new OrderedPacketSenderError('invalidRequest','待发送请求需要预算内包体、取消信号、绝对期限和同步提交端口。'));
    if(!request||types.isProxy(request)||![Object.prototype,null].includes(Object.getPrototypeOf(request))||Reflect.ownKeys(request).length!==3)return invalidRequest();
    const fields=['signal','deadlineMonoMs','commit'].map(key=>Object.getOwnPropertyDescriptor(request,key));
    if(fields.some(field=>!field||!Object.hasOwn(field,'value')))return invalidRequest();
    const requestSignal=fields[0]?.value;const deadlineMonoMs=fields[1]?.value;const commit=fields[2]?.value;
    if(!(requestSignal instanceof AbortSignal)||!Number.isFinite(deadlineMonoMs)||deadlineMonoMs<0||typeof commit!=='function')return invalidRequest();
    let input;try{input=snapshotBytes(body,orderedSenderLimits.maxBodyBytes);}catch{return invalidRequest();}
    if(terminal)return Promise.reject(new OrderedPacketSenderError('closed','有序发送已经结束。',terminal.error));
    if(queue.length+(activeEntry?1:0)>=orderedSenderLimits.maxQueuedOperations||queuedBytes+activeBodyBytes+input.length>orderedSenderLimits.maxQueuedBytes)return Promise.reject(new OrderedPacketSenderError('queueBudget','待发送请求超过排队数量或字节预算。'));
    return new Promise((resolve,reject)=>{
      const entry=/** @type {Entry} */({body:input.bytes,byteLength:input.length,signal:requestSignal,deadlineMonoMs,commit,done:false,writeAttempted:false,resolve,reject,cancelTimer:()=>{},removeAbort:()=>{}});
      const invalid=qualify(entry);if(invalid){reject(invalid);return;}
      queue.push(entry);queuedBytes+=entry.byteLength;
      const abort=()=>rejectEntry(entry,new OrderedPacketSenderError('cancelled','待发送请求已经取消。'));
      entry.removeAbort=()=>requestSignal.removeEventListener('abort',abort);
      try{requestSignal.addEventListener('abort',abort,{once:true});}catch(error){rejectEntry(entry,new OrderedPacketSenderError('requestSignalFailed','发送请求的取消监听建立失败。',error));}
      try{entry.cancelTimer=clock.scheduleAt(deadlineMonoMs,()=>{try{if(now()<deadlineMonoMs)throw new Error('发送期限回调提前执行。');rejectEntry(entry,new OrderedPacketSenderError('expired','待发送请求已经到期。'));}catch(error){fail('requestTimerFailed','发送请求的期限计时失败。',error);}});if(entry.done){const error=releaseCleanup(entry.cancelTimer);if(error)cleanupErrors.push(error);}}
      catch(error){if(entry.done){cleanupErrors.push(error);checkSettle();}else rejectEntry(entry,new OrderedPacketSenderError('requestTimerFailed','发送请求的期限计时器建立失败。',error));}
      if(requestSignal.aborted&&!entry.done)abort();schedulePump();
    });
  }
  /** @param {()=>boolean} apply */
  function reviseFormat(apply) {
    if(terminal)return false;
    if(typeof apply!=='function')throw new TypeError('发送格式修订需要同步应用端口。');
    if(formatUpdating){fail('formatUpdateFailed','发送格式不能嵌套修订。');return false;}
    formatRevision++;formatUpdating=true;
    try{const accepted=/** @type {unknown} */(apply());if(isThenable(accepted)){void Promise.resolve(accepted).catch(()=>{});throw new TypeError('发送格式修订必须同步完成。');}if(accepted!==true)throw new TypeError('消息帧端口未接受格式修订。');if(terminal||signal.aborted)return false;wake();schedulePump();return true;}
    catch(error){fail('formatUpdateFailed','发送格式修订失败。',error);return false;}
    finally{formatUpdating=false;wake();}
  }
  try{
    listenersAttached=true;Reflect.apply(onSocket,socket,['drain',onDrain]);
    if(!terminal)Reflect.apply(onSocket,socket,['error',onSocketError]);
    if(!terminal)Reflect.apply(onSocket,socket,['close',onSocketClose]);
    if(!terminal){if(signal.aborted)stop('cancelled');else signal.addEventListener('abort',onAbort,{once:true});}
    if(terminal)detach();
  }
  catch(error){stop('constructionFailed');detach();throw error;}
  return Object.freeze({enqueue,stop,settle,reviseFormat,inspect});
}
