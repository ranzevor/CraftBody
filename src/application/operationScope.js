import { ActionAdmissionError } from '../contracts/operation.js';
import {createResourceScope} from '../sessions/resourceScope.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../contracts/kernel.js').CleanupContext} CleanupContext */
/** @typedef {Pick<import('../sessions/effectLedger.js').SettlementResult,'confirmedChanges'|'unknownEffects'>} EffectSummary */
/** @typedef {Readonly<{status:'settled'|'isolated'|'timeout',releasedResources:readonly object[],confirmedChanges:EffectSummary['confirmedChanges']|null,unknownEffects:EffectSummary['unknownEffects']|null,issues:readonly Readonly<{code:string,resource?:object}>[]}>} OperationCleanupResult */
/** @typedef {{root:ActionContext,cleanup:CleanupContext|null,result:Promise<OperationCleanupResult>|null}} OperationRecord */

/** @param {unknown} value @param {readonly string[]} fields @param {readonly string[]} [optional] */
function dataFields(value,fields,optional=[]) {
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw new TypeError('效果汇总必须是普通数据。');
  const keys=Reflect.ownKeys(value);if(keys.some(key=>typeof key!=='string'||![...fields,...optional].includes(key)))throw new TypeError('效果汇总包含额外字段。');
  /** @type {Record<string,unknown>} */
  const data={};
  for(const key of [...fields,...optional]) {
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(!descriptor&&optional.includes(key))continue;
    if(!descriptor||!('value' in descriptor)||!descriptor.enumerable)throw new TypeError('效果汇总字段不是明确数据。');
    data[key]=descriptor.value;
  }
  return data;
}
/** @param {unknown} value */
function opaqueRef(value) {
  if(!value||typeof value!=='object'||!Object.isFrozen(value)||Reflect.ownKeys(value).length!==0)throw new TypeError('效果引用必须是不可变的opaque对象。');
  return value;
}
/** @param {unknown} value */
function description(value) {
  const data=dataFields(value,['kind','targetRef']);
  if(!['motion','view','dig','place','equipment','itemUse','window','interact','chat','wake','dismount'].includes(/** @type {string} */(data.kind))||(data.targetRef!==null&&(typeof data.targetRef!=='string'||!data.targetRef)))throw new TypeError('效果描述无效。');
  return Object.freeze({kind:/** @type {import('../sessions/sendGuard.js').EffectKind} */(data.kind),targetRef:/** @type {string|null} */(data.targetRef)});
}
/** @param {unknown} value @param {string} operationRef @returns {EffectSummary} */
function projectEffects(value,operationRef) {
  const data=dataFields(value,['confirmedChanges','unknownEffects'],['operationRef']);
  if(Object.hasOwn(data,'operationRef')&&data.operationRef!==operationRef)throw new TypeError('效果汇总不属于当前操作。');
  if(!Array.isArray(data.confirmedChanges)||!Array.isArray(data.unknownEffects))throw new TypeError('效果汇总需要完整数组。');
  const confirmedChanges=data.confirmedChanges.map(value=>{
    const item=dataFields(value,['effectRef','description','change']);const change=dataFields(item.change,['objectRef','stateRevision']);
    if(typeof change.objectRef!=='string'||!change.objectRef||!Number.isSafeInteger(change.stateRevision)||/** @type {number} */(change.stateRevision)<0)throw new TypeError('已确认变化无效。');
    return Object.freeze({effectRef:opaqueRef(item.effectRef),description:description(item.description),change:Object.freeze({objectRef:change.objectRef,stateRevision:/** @type {number} */(change.stateRevision)})});
  });
  const unknownEffects=data.unknownEffects.map(value=>{
    const item=dataFields(value,['effectRef','description','submission']);
    if(item.submission!=='accepted'&&item.submission!=='uncertain')throw new TypeError('未知效果提交状态无效。');
    return Object.freeze({effectRef:opaqueRef(item.effectRef),description:description(item.description),submission:item.submission});
  });
  return Object.freeze({confirmedChanges:Object.freeze(confirmedChanges),unknownEffects:Object.freeze(unknownEffects)});
}

/** @param {{contexts:ReturnType<typeof import('./actionContext.js').createContextFactory>,clock:import('../contracts/kernel.js').ClockPort,settleEffects:(operationRef:string)=>EffectSummary,isolate:(reason:string)=>unknown,onResult?:(result:OperationCleanupResult)=>unknown}} options */
export function createOperationScope({contexts,clock,settleEffects,isolate,onResult}) {
  const resources=createResourceScope({clock});
  /** @type {WeakMap<ActionContext,OperationRecord>} */
  const roots=new WeakMap();
  /** @type {Map<string,OperationRecord>} */
  const operations=new Map();
  let disposed=false;
  /** @type {Promise<readonly OperationCleanupResult[]>|null} */
  let disposing=null;
  /** @param {import('../contracts/kernel.js').AuthorizationScope} scope @param {number} budgetMs @param {number} [notAfterMonoMs] */
  function begin(scope,budgetMs,notAfterMonoMs) {
    if(disposed)throw new ActionAdmissionError('disposed','操作作用域已经关闭。');
    const root=contexts.beginOperation(scope,budgetMs,notAfterMonoMs);
    const record={root,cleanup:null,result:null};roots.set(root,record);operations.set(root.operationRef,record);
    const abort=()=>{settle(root);};
    root.signal.addEventListener('abort',abort,{once:true});
    resources.register(root,()=>{root.signal.removeEventListener('abort',abort);contexts.retire(root.operationRef);},root);
    return root;
  }
  /** @param {ActionContext} context @param {(cleanup:CleanupContext)=>unknown} disposer @param {object} [resourceIdentity] */
  function register(context,disposer,resourceIdentity) {
    const validity=contexts.validate(context);const record=operations.get(context.operationRef);
    if(!validity.valid||!record||record.result||disposed)throw new Error('操作不能登记新资源。');
    return resources.register(record.root,()=>{
      if(!record.cleanup)throw new Error('操作清理上下文未签发。');
      return disposer(record.cleanup);
    },resourceIdentity);
  }
  /** @param {ActionContext} root @returns {Promise<OperationCleanupResult>} */
  function settle(root) {
    const record=roots.get(root);if(!record)throw new Error('根操作未签发。');
    if(record.result)return record.result;
    /** @type {(result:OperationCleanupResult)=>void} */
    let finish=()=>{};
    const promise=new Promise(/** @param {(result:OperationCleanupResult)=>void} resolve */ resolve=>{finish=resolve;});record.result=promise;
    /** @param {OperationCleanupResult} summary */
    function publish(summary) {
      operations.delete(root.operationRef);
      try{contexts.retire(root.operationRef);}catch{
        summary=Object.freeze({...summary,status:'isolated',issues:Object.freeze([...summary.issues,Object.freeze({code:'contextReleaseFailed'})])});
      }
      if(summary.status!=='settled')try{Promise.resolve(isolate('operationCleanupIncomplete')).catch(()=>{});}catch{}
      finish(summary);
      try{Promise.resolve(onResult?.(summary)).catch(()=>{});}catch{}
    }
    /** @type {Promise<import('../sessions/resourceScope.js').ScopeResult>} */let releasing;
    try{
      record.cleanup=contexts.beginCleanup(root.operationRef);
      releasing=resources.settle(root,{deadlineMonoMs:record.cleanup.cleanupDeadlineMonoMs,signal:record.cleanup.signal});
    }catch(error){releasing=Promise.reject(error);}
    releasing.then(result=>{
      let effects=/** @type {EffectSummary|null} */(null);
      let effectFailure=false;
      try{effects=projectEffects(settleEffects(root.operationRef),root.operationRef);}catch{effectFailure=true;}
      const complete=result.status==='settled'&&!result.pending.length&&!result.issues.length&&!effectFailure;
      const issues=effectFailure?Object.freeze([...result.issues,Object.freeze({code:'effectSettlementFailed'})]):result.issues;
      publish(Object.freeze({status:/** @type {'settled'|'isolated'|'timeout'} */(complete?'settled':result.status==='timeout'?'timeout':'isolated'),releasedResources:result.released,confirmedChanges:effects?.confirmedChanges??null,unknownEffects:effects?.unknownEffects??null,issues}));
    },()=>{
      let clockFailure=false;try{const value=clock.nowMonoMs();clockFailure=!Number.isFinite(value)||value<0;}catch{clockFailure=true;}
      try{contexts.cancel(root.operationRef,'cleanupFailed');}catch{}
      try{void resources.settle(root,{deadlineMonoMs:0}).catch(()=>{});}catch{}
      let effects=/** @type {EffectSummary|null} */(null);try{effects=projectEffects(settleEffects(root.operationRef),root.operationRef);}catch{}
      publish(Object.freeze({status:'isolated',releasedResources:Object.freeze([]),confirmedChanges:effects?.confirmedChanges??null,unknownEffects:effects?.unknownEffects??null,issues:Object.freeze([{code:clockFailure?'cleanupClockFailed':'cleanupSetupFailed'}])}));
    }).catch(()=>{
      // 发布及内部回调的异常也不能留下已缓存而永不完成的Promise。
      publish(Object.freeze({status:'isolated',releasedResources:Object.freeze([]),confirmedChanges:null,unknownEffects:null,issues:Object.freeze([{code:'cleanupPublicationFailed'}])}));
    });
    return promise;
  }
  function dispose() {
    if(disposing)return disposing;
    disposed=true;
    /** @type {(result:readonly OperationCleanupResult[])=>void} */
    let finish=()=>{};
    disposing=new Promise(/** @param {(result:readonly OperationCleanupResult[])=>void} resolve */ resolve=>{finish=resolve;});
    Promise.all([...operations.values()].map(record=>settle(record.root))).then(results=>{
      try{contexts.dispose();}catch{
        try{Promise.resolve(isolate('contextReleaseFailed')).catch(()=>{});}catch{}
        results.push(Object.freeze({status:'isolated',releasedResources:Object.freeze([]),confirmedChanges:null,unknownEffects:null,issues:Object.freeze([{code:'contextReleaseFailed'}])}));
      }
      finish(Object.freeze(results));
    });
    return disposing;
  }
  return Object.freeze({begin,register,settle,dispose});
}
