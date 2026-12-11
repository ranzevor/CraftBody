import { ActionAdmissionError } from '../contracts/operation.js';
import { deepFreeze } from '../contracts/immutable.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../contracts/kernel.js').AuthorizationScope} AuthorizationScope */
/** @typedef {import('../contracts/kernel.js').CleanupContext} CleanupContext */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} ContextValidationResult */
/** @typedef {{root:ActionContext,controller:AbortController,contexts:Set<ActionContext>,cleanup:CleanupContext|null,cancelDeadline:()=>void}} Operation */

/** @param {{sessionRef:string,botRef:string,clock:import('../contracts/kernel.js').ClockPort,getSnapshot:()=>import('../contracts/kernel.js').SessionSnapshot,permissions:readonly string[],cleanupTimeoutMs:number,advanceExecution:()=>void,settleExecution:(operationRef:string,deadlineMonoMs:number)=>Promise<boolean>,isolate:(reason:string)=>void}} options */
export function createContextFactory({sessionRef,botRef,clock,getSnapshot,permissions,cleanupTimeoutMs,advanceExecution,settleExecution,isolate}) {
  if (!sessionRef || !botRef || !Number.isFinite(cleanupTimeoutMs) || cleanupTimeoutMs <= 0) throw new TypeError('上下文装配参数无效。');
  const allowedPermissions = new Set(permissions);
  if (!permissions.length || allowedPermissions.size !== permissions.length || permissions.some(value=>typeof value!=='string'||!value)) throw new TypeError('权限范围无效。');
  /** @type {WeakMap<object,{context:ActionContext,operation:Operation}>} */
  const issued = new WeakMap();
  /** @type {WeakSet<CleanupContext>} */
  const cleanupIssued = new WeakSet();
  /** @type {Map<string,Operation>} */
  const operations = new Map();
  let serial = 0;
  let disposed=false;
  /** @param {number} budgetMs */
  function deadline(budgetMs) {
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new RangeError('动作预算必须是正的有限时长。');
    const current=clock.nowMonoMs();
    if(!Number.isFinite(current)||current<0)throw new RangeError('动作时钟无效。');
    const result = current+budgetMs;
    if (!Number.isFinite(result)) throw new RangeError('动作期限无效。');
    return result;
  }
  /** @param {AuthorizationScope} scope @param {AuthorizationScope} [parent] */
  function narrowScope(scope,parent) {
    const allowed = parent ? new Set(parent.permissions) : allowedPermissions;
    if (!scope || scope.botRef!==botRef || !Array.isArray(scope.permissions) || !scope.permissions.length || new Set(scope.permissions).size!==scope.permissions.length || scope.permissions.some(value=>!allowed.has(value))) throw new TypeError('权限不能越过已授予范围。');
    return deepFreeze({botRef,permissions:[...scope.permissions]});
  }
  /** @param {unknown} candidate @returns {ContextValidationResult} */
  function validate(candidate) {
    const binding = candidate !== null && typeof candidate === 'object' ? issued.get(candidate) : null;
    if (!binding) return {valid:false,reason:'unissuedContext'};
    const context = binding.context;
    const snapshot = getSnapshot();
    if (snapshot.sessionRef!==sessionRef || context.sessionRef!==sessionRef) return {valid:false,reason:'wrongSession'};
    if (context.signal.aborted) return {valid:false,reason:'cancelled'};
    if (clock.nowMonoMs()>=context.deadlineMonoMs) return {valid:false,reason:'expired'};
    if (snapshot.isolated) return {valid:false,reason:'isolated'};
    if (snapshot.state!=='ready') return {valid:false,reason:'notReady'};
    if (context.epoch!==snapshot.epoch) return {valid:false,reason:'staleConnection'};
    if (context.dimensionEpoch!==snapshot.dimensionEpoch) return {valid:false,reason:'staleDimension'};
    if (context.executionGeneration!==snapshot.executionGeneration) return {valid:false,reason:'staleExecution'};
    return {valid:true};
  }
  /** @param {AuthorizationScope} scope @param {number} budgetMs @param {number} [notAfterMonoMs] @returns {ActionContext} */
  function beginOperation(scope,budgetMs,notAfterMonoMs=Infinity) {
    if(notAfterMonoMs!==Infinity&&(!Number.isFinite(notAfterMonoMs)||notAfterMonoMs<0))throw new RangeError('操作绝对期限上限无效。');
    if(disposed) throw new ActionAdmissionError('disposed','上下文工厂已关闭。');
    const snapshot=getSnapshot();
    if(snapshot.sessionRef!==sessionRef)throw new Error('会话签发归属错误。');
    if(snapshot.state!=='ready'||snapshot.isolated) throw new ActionAdmissionError('notReady','会话尚未就绪。');
    const authorizationScope=narrowScope(scope);
    const deadlineMonoMs=Math.min(deadline(budgetMs),notAfterMonoMs);
    const controller=new AbortController();
    const root=Object.freeze({contextRef:sessionRef+':ctx:'+ ++serial,sessionRef,epoch:snapshot.epoch,dimensionEpoch:snapshot.dimensionEpoch,executionGeneration:snapshot.executionGeneration,operationRef:sessionRef+':op:'+snapshot.epoch+':'+serial,parentContextRef:null,authorizationScope,signal:controller.signal,clock,deadlineMonoMs,operationDeadlineMonoMs:deadlineMonoMs});
    const operation={root,controller,contexts:new Set([root]),cleanup:null,cancelDeadline:()=>{}};
    issued.set(root,{context:root,operation}); operations.set(root.operationRef,operation);
    operation.cancelDeadline=clock.scheduleAt(deadlineMonoMs,()=>controller.abort('deadline'));
    return root;
  }
  /** @param {ActionContext} parent @param {number} budgetMs @param {AuthorizationScope} [scope] @returns {ActionContext} */
  function child(parent,budgetMs,scope=parent.authorizationScope) {
    const validity=validate(parent);
    if(!validity.valid) throw new Error('父上下文无效：'+validity.reason);
    const operation=issued.get(parent)?.operation;
    if(!operation) throw new Error('父上下文未签发。');
    const context=Object.freeze({...parent,contextRef:sessionRef+':ctx:'+ ++serial,parentContextRef:parent.contextRef,authorizationScope:narrowScope(scope,parent.authorizationScope),deadlineMonoMs:Math.min(parent.deadlineMonoMs,deadline(budgetMs))});
    issued.set(context,{context,operation});operation.contexts.add(context);
    return context;
  }
  /** @param {string} operationRef @param {string} reason @returns {Promise<ActionContext>} */
  async function replaceExecution(operationRef,reason) {
    const operation=operations.get(operationRef);
    if(!operation || operation.controller.signal.aborted || clock.nowMonoMs()>=operation.root.deadlineMonoMs) throw new Error('操作已经结束或到期。');
    const before=getSnapshot();
    if(before.state!=='ready'||before.isolated||before.epoch!==operation.root.epoch||before.dimensionEpoch!==operation.root.dimensionEpoch) throw new Error('操作所属会话已失效。');
    advanceExecution();
    const replacementGeneration=getSnapshot().executionGeneration;
    const cleanupDeadlineMonoMs=Math.min(operation.root.deadlineMonoMs,clock.nowMonoMs()+cleanupTimeoutMs);
    const timer=new AbortController();
    let settled=false;
    try {
      settled=await Promise.race([
        Promise.resolve().then(()=>settleExecution(operationRef,cleanupDeadlineMonoMs)),
        clock.waitUntil(cleanupDeadlineMonoMs,timer.signal).then(()=>false),
      ]);
    } catch { settled=false; } finally {timer.abort();}
    if(clock.nowMonoMs()>=cleanupDeadlineMonoMs) settled=false;
    if(!settled) {isolate('replacementCleanupFailed');cancel(operationRef,'replacementCleanupFailed');}
    const after=getSnapshot();
    if(!settled||operation.controller.signal.aborted||clock.nowMonoMs()>=operation.root.deadlineMonoMs||after.state!=='ready'||after.isolated||after.epoch!==before.epoch||after.dimensionEpoch!==before.dimensionEpoch||after.executionGeneration!==replacementGeneration) throw new Error('执行替换未完成收敛：'+reason);
    const context=Object.freeze({...operation.root,contextRef:sessionRef+':ctx:'+ ++serial,parentContextRef:operation.root.contextRef,executionGeneration:replacementGeneration});
    issued.set(context,{context,operation});operation.contexts.add(context);
    return context;
  }
  /** @param {string} operationRef @param {string} reason */
  function cancel(operationRef,reason) {
    const operation=operations.get(operationRef);
    if(!operation) return false;
    operation.controller.abort(reason);const release=operation.cancelDeadline;operation.cancelDeadline=()=>{};release();
    return true;
  }
  /** @param {string} reason */
  function invalidateAll(reason) { for(const ref of operations.keys()) cancel(ref,reason); }
  /** @param {string} operationRef @returns {CleanupContext} */
  function beginCleanup(operationRef) {
    const operation=operations.get(operationRef);
    if(!operation) throw new Error('操作未签发。');
    if(operation.cleanup) return operation.cleanup;
    const root=operation.root;
    const context=Object.freeze({contextRef:sessionRef+':cleanup:'+ ++serial,sessionRef,operationRef,epoch:root.epoch,dimensionEpoch:root.dimensionEpoch,signal:new AbortController().signal,clock,cleanupDeadlineMonoMs:deadline(cleanupTimeoutMs)});
    operation.cleanup=context;cleanupIssued.add(context);
    cancel(operationRef,'cleanup');
    return context;
  }
  /** @param {CleanupContext} context @returns {ContextValidationResult} */
  function validateCleanup(context) {
    if(!cleanupIssued.has(context)) return {valid:false,reason:'unissuedCleanup'};
    if(context.signal.aborted || clock.nowMonoMs()>=context.cleanupDeadlineMonoMs) return {valid:false,reason:'cleanupExpired'};
    if(getSnapshot().epoch!==context.epoch) return {valid:false,reason:'wrongConnection'};
    return {valid:true};
  }
  /** @param {string} operationRef */
  function retire(operationRef) {
    const operation=operations.get(operationRef);
    if(!operation) return false;
    try{cancel(operationRef,'settled');}
    finally{
      for(const context of operation.contexts)issued.delete(context);
      if(operation.cleanup)cleanupIssued.delete(operation.cleanup);
      operations.delete(operationRef);
    }
    return true;
  }
  function dispose() { if(disposed)return;disposed=true;const errors=[];for(const operationRef of [...operations.keys()])try{retire(operationRef);}catch(error){errors.push(error);}if(errors.length)throw new AggregateError(errors,'上下文计时资源未确认释放。'); }
  return Object.freeze({dispose,beginOperation,child,replaceExecution,validate,cancel,invalidateAll,beginCleanup,validateCleanup,retire});
}
