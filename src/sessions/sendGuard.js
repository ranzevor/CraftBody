/** @typedef {import('../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} Validity */
/** @typedef {import('../contracts/effects.js').EffectKind} EffectKind */
/** @typedef {import('../contracts/effects.js').EffectSpec} EffectSpec */
/** @typedef {import('../contracts/effects.js').EffectIntent} EffectIntent */
/** @typedef {import('../contracts/effects.js').ConstructionClaim} ConstructionClaim */
/** @typedef {import('../contracts/effects.js').SendReceipt} SendReceipt */

const resourcesByKind=Object.freeze({motion:['motion'],view:['view'],dig:['hand','terrain','equipment'],place:['hand','terrain','equipment'],equipment:['equipment','hand'],itemUse:['hand','itemUse'],window:['window','hand'],interact:['hand'],chat:['chat'],wake:['wake'],dismount:['dismount']});

/** @template {object} T @param {T} spec @param {readonly string[]} fields @returns {T} */
function requireDataSpec(spec,fields) {
  if(!spec||typeof spec!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(spec))) throw new TypeError('效果契约必须是普通数据对象。');
  const keys=Reflect.ownKeys(spec);
  if(keys.length!==fields.length||keys.some(key=>typeof key!=='string'||!fields.includes(key))) throw new TypeError('效果契约字段不完整或包含额外字段。');
  /** @type {Record<string,unknown>} */
  const data={};
  for(const field of fields) {
    const descriptor=Object.getOwnPropertyDescriptor(spec,field);
    if(!descriptor||!('value' in descriptor)||!descriptor.enumerable) throw new TypeError('效果契约只能包含明确的数据字段。');
    Object.defineProperty(data,field,{value:descriptor.value,enumerable:true});
  }
  return /** @type {T} */(data);
}

/** @typedef {import('../contracts/kernel.js').CleanupContext} CleanupContext */
/** @typedef {{validateContext:(context:CleanupContext)=>Validity,validateClaim:(claim:object,context:CleanupContext)=>Validity,allowWindowReturn?:(claim:object,context:CleanupContext)=>boolean,allowItemRelease?:(claim:object,context:CleanupContext,target:string|null)=>boolean,allowDigAbort?:(claim:object,context:CleanupContext,target:string|null)=>boolean,allowLeverReset?:(claim:object,context:CleanupContext,target:string|null)=>boolean,onSubmitted:(intent:EffectIntent,context:CleanupContext)=>unknown,onUncertainEffect:(intent:EffectIntent,context:CleanupContext)=>unknown}} CleanupPorts */
/** @param {{clock:import('../contracts/kernel.js').ClockPort,sessionRef:string,validateContext:(context:ActionContext)=>Validity,validateLease:(lease:object,context:ActionContext,resources:readonly string[])=>Validity,validateEffect:(intent:EffectIntent,context:ActionContext)=>Validity,checkMovement:(context:ActionContext,intent:EffectIntent)=>Validity,validateClaim:(claim:ConstructionClaim,context:ActionContext)=>Validity,writer:(intent:EffectIntent)=>unknown,onSubmitted?:(intent:EffectIntent,context:ActionContext)=>unknown,onUncertainEffect:(intent:EffectIntent,context:ActionContext)=>void,cleanup?:CleanupPorts}} options */
export function createSendGuard({clock,sessionRef,validateContext,validateLease,validateEffect,checkMovement,validateClaim,writer,onSubmitted,onUncertainEffect,cleanup}) {
  /** @type {WeakMap<EffectIntent,{context:ActionContext,consumed:boolean}>} */
  const intents=new WeakMap();
  /** @type {WeakMap<ConstructionClaim,{context:ActionContext,consumed:boolean}>} */
  const claims=new WeakMap();
  /** @type {WeakMap<object,{transaction:import('../contracts/kernel.js').WorkTransaction,claim:ConstructionClaim}>} */
  const transactions=new WeakMap();
  /** @type {WeakMap<EffectIntent,{context:CleanupContext,claim:object,consumed:boolean}>} */ const cleanupIntents=new WeakMap();
  let serial=0;
  /** @param {EffectSpec} spec @param {ActionContext} context @returns {EffectIntent} */
  function issueIntent(spec,context) {
    spec=requireDataSpec(spec,['kind','targetRef','expectedRevision']);
    const validity=validateContext(context);
    if(!validity.valid) throw new Error('上下文无效：'+validity.reason);
    if(!Object.hasOwn(resourcesByKind,spec.kind)||Reflect.ownKeys(spec).some(key=>typeof key!=='string'||!['kind','targetRef','expectedRevision'].includes(key))) throw new TypeError('效果必须使用具名契约。');
    if((spec.targetRef!==null&&(typeof spec.targetRef!=='string'||!spec.targetRef))||(spec.expectedRevision!==null&&(!Number.isSafeInteger(spec.expectedRevision)||spec.expectedRevision<0))) throw new TypeError('效果目标及修订无效。');
    const intent=Object.freeze({...spec,intentRef:sessionRef+':intent:'+ ++serial});
    intents.set(intent,{context,consumed:false});return intent;
  }
  /** @param {Omit<ConstructionClaim,'commandRef'>} spec @param {ActionContext} context @returns {ConstructionClaim} */
  function claimConstruction(spec,context) {
    spec=requireDataSpec(spec,['planGeneration','nodeRef','kind','targetRef','expectedRevision','deadlineMonoMs']);
    const validity=validateContext(context);
    if(!validity.valid) throw new Error('上下文无效：'+validity.reason);
    if(!['dig','place'].includes(spec.kind)||typeof spec.nodeRef!=='string'||!spec.nodeRef||typeof spec.targetRef!=='string'||!spec.targetRef||![spec.planGeneration,spec.expectedRevision].every(n=>Number.isSafeInteger(n)&&n>=0)||!Number.isFinite(spec.deadlineMonoMs)||spec.deadlineMonoMs<=clock.nowMonoMs()||spec.deadlineMonoMs>context.deadlineMonoMs||Reflect.ownKeys(spec).some(key=>typeof key!=='string'||!['planGeneration','nodeRef','kind','targetRef','expectedRevision','deadlineMonoMs'].includes(key))) throw new TypeError('施工领取范围无效。');
    const claim=Object.freeze({...spec,commandRef:sessionRef+':claim:'+ ++serial});
    const permission=validateClaim(claim,context);
    if(!permission.valid) throw new Error('施工条件未满足：'+permission.reason);
    claims.set(claim,{context,consumed:false});return claim;
  }
  /** @param {EffectIntent} intent @param {ActionContext} context @param {object} lease @param {ConstructionClaim} [claim] @returns {SendReceipt} */
  function commit(intent,context,lease,claim) {
    const record=intents.get(intent);
    if(!record||record.context!==context||record.consumed) return {status:'rejected',reason:'unissuedOrConsumedIntent'};
    const validity=validateContext(context);
    if(!validity.valid) return {status:'rejected',reason:validity.reason};
    if(context.sessionRef!==sessionRef||!context.authorizationScope.permissions.includes(intent.kind)) return {status:'rejected',reason:'unauthorizedEffect'};
    const leaseValidity=validateLease(lease,context,resourcesByKind[intent.kind]);
    if(!leaseValidity.valid) return {status:'rejected',reason:leaseValidity.reason};
    const effectValidity=validateEffect(intent,context);
    if(!effectValidity.valid) return {status:'rejected',reason:effectValidity.reason};
    const movementValidity=checkMovement(context,intent);
    if(!movementValidity.valid) return {status:'rejected',reason:movementValidity.reason};
    if(intent.kind==='dig'||intent.kind==='place') {
      const claimRecord=claim&&claims.get(claim);
      if(!claim||!claimRecord||claimRecord.context!==context||claimRecord.consumed||claim.kind!==intent.kind||claim.targetRef!==intent.targetRef||claim.expectedRevision!==intent.expectedRevision) return {status:'rejected',reason:'unissuedOrConsumedClaim'};
      if(clock.nowMonoMs()>=claim.deadlineMonoMs) return {status:'rejected',reason:'claimExpired'};
      const claimValidity=validateClaim(claim,context);
      if(!claimValidity.valid) return {status:'rejected',reason:claimValidity.reason};
      claimRecord.consumed=true;
    } else if(claim) return {status:'rejected',reason:'unexpectedClaim'};
    const finalValidity=validateContext(context);
    if(!finalValidity.valid) return {status:'rejected',reason:finalValidity.reason};
    const finalLease=validateLease(lease,context,resourcesByKind[intent.kind]);
    if(!finalLease.valid) return {status:'rejected',reason:finalLease.reason};
    if(claim) {
      const finalClaim=validateClaim(claim,context);
      if(!finalClaim.valid) return {status:'rejected',reason:finalClaim.reason};
    }
    const finalNow=clock.nowMonoMs();
    if(finalNow>=context.deadlineMonoMs) return {status:'rejected',reason:'expired'};
    if(claim&&finalNow>=claim.deadlineMonoMs) return {status:'rejected',reason:'claimExpired'};
    const leaseDeadline=Reflect.get(lease,'expiresAtMonoMs');
    if(typeof leaseDeadline!=='number'||!Number.isFinite(leaseDeadline)||finalNow>=leaseDeadline) return {status:'rejected',reason:'leaseExpired'};
    record.consumed=true;
    try {
      const result=writer(intent);
      if(result!==null&&(typeof result==='object'||typeof result==='function')&&typeof Reflect.get(result,'then')==='function') {Promise.resolve(result).catch(()=>{});throw new Error('最终writer必须同步提交。');}
      const recorded=onSubmitted?.(intent,context);
      if(recorded!==null&&(typeof recorded==='object'||typeof recorded==='function')&&typeof Reflect.get(recorded,'then')==='function') {Promise.resolve(recorded).catch(()=>{});throw new Error('效果登记必须同步完成。');}
      if((intent.kind==='dig'||intent.kind==='place')&&claim&&intent.targetRef!==null&&intent.expectedRevision!==null) {
        const transactionRef=Object.freeze({});
        transactions.set(transactionRef,{claim,transaction:Object.freeze({txnRef:transactionRef,kind:intent.kind,context,lease,targetRef:intent.targetRef,targetRevision:intent.expectedRevision,acceptedMonoMs:clock.nowMonoMs(),hardDeadlineMonoMs:Math.min(context.deadlineMonoMs,claim.deadlineMonoMs)})});
        return {status:'accepted',reason:'submitted',transactionRef};
      }
      return {status:'accepted',reason:'submitted'};
    }
    catch {try{Promise.resolve(onUncertainEffect(intent,context)).catch(()=>{});}catch{}return {status:'rejected',reason:'effectUncertain'};}
  }
  /** @param {object} transactionRef */
  function describeTransaction(transactionRef) {return transactions.get(transactionRef)?.transaction??null;}
  /** @param {object} transactionRef @returns {Validity} */
  function validateTransaction(transactionRef) {
    const record=transactions.get(transactionRef);
    if(!record) return {valid:false,reason:'unissuedTransaction'};
    const {transaction,claim}=record;
    const claimValidity=validateClaim(claim,transaction.context);
    if(!claimValidity.valid) return claimValidity;
    const validity=validateContext(transaction.context);
    if(!validity.valid) return validity;
    if(clock.nowMonoMs()>=transaction.hardDeadlineMonoMs) return {valid:false,reason:'transactionExpired'};
    const leaseValidity=validateLease(transaction.lease,transaction.context,resourcesByKind[transaction.kind]);
    if(!leaseValidity.valid) return leaseValidity;
    return validateEffect({kind:transaction.kind,targetRef:transaction.targetRef,expectedRevision:transaction.targetRevision,intentRef:'work'},transaction.context);
  }
  /** @param {EffectSpec} spec @param {CleanupContext} context @param {object} claim */
  function issueCleanupIntent(spec, context, claim) {
    if (!cleanup || !cleanup.validateContext(context).valid || !cleanup.validateClaim(claim, context).valid) throw new Error('清理上下文或操作凭据无效。');
    spec = requireDataSpec(spec, ['kind','targetRef','expectedRevision']);
    const allowed=spec.kind==='window'&&(!cleanup.allowWindowReturn||cleanup.allowWindowReturn(claim,context))||spec.kind==='dig'&&cleanup.allowDigAbort?.(claim,context,spec.targetRef)===true||
      spec.kind==='itemUse'&&cleanup.allowItemRelease?.(claim,context,spec.targetRef)===true||
      spec.kind==='interact'&&cleanup.allowLeverReset?.(claim,context,spec.targetRef)===true;
    if (!allowed || typeof spec.targetRef !== 'string' || !spec.targetRef || spec.expectedRevision !== null) throw new TypeError('清理请求的动作、目标或预期修订无效。');
    const intent = Object.freeze({ ...spec, intentRef: sessionRef + ':return:' + ++serial });
    cleanupIntents.set(intent, { context, claim, consumed: false });
    return intent;
  }
  /** @param {EffectIntent} intent @param {CleanupContext} context @param {object} claim @returns {SendReceipt} */
  function commitCleanup(intent, context, claim) {
    const record = cleanupIntents.get(intent);
    if (!cleanup || !record || record.context !== context || record.claim !== claim || record.consumed) return { status:'rejected',reason:'unissuedCleanupIntent' };
    for (let check = 0; check < 2; check++) {
      const validContext = cleanup.validateContext(context), validClaim = cleanup.validateClaim(claim, context);
      if(intent.kind==='window'&&cleanup.allowWindowReturn&&!cleanup.allowWindowReturn(claim,context)||
        intent.kind==='itemUse'&&cleanup.allowItemRelease?.(claim,context,intent.targetRef)!==true||
        intent.kind==='interact'&&cleanup.allowLeverReset?.(claim,context,intent.targetRef)!==true||
        intent.kind==='dig'&&cleanup.allowDigAbort?.(claim,context,intent.targetRef)!==true)return {status:'rejected',reason:'cleanupRejected'};
      if (!validContext.valid || !validClaim.valid) return { status:'rejected',reason:!validContext.valid?validContext.reason:!validClaim.valid?validClaim.reason:'cleanupRejected' };
    }
    if (context.sessionRef !== sessionRef || clock.nowMonoMs() >= context.cleanupDeadlineMonoMs) return { status:'rejected',reason:'cleanupExpired' };
    record.consumed = true;
    try {
      const result = writer(intent);
      if (result !== null && typeof result === 'object' && typeof Reflect.get(result,'then') === 'function') { void Promise.resolve(result).catch(()=>{}); throw new Error('清理写入必须同步完成。'); }
      const registered = cleanup.onSubmitted(intent, context);
      if (registered !== null && typeof registered === 'object' && typeof Reflect.get(registered,'then') === 'function') { void Promise.resolve(registered).catch(()=>{}); throw new Error('清理效果登记必须同步完成。'); }
      return { status:'accepted',reason:'submitted' };
    } catch { try { void Promise.resolve(cleanup.onUncertainEffect(intent,context)).catch(()=>{}); } catch {} return { status:'rejected',reason:'effectUncertain' }; }
  }
  return Object.freeze({transactionPort:Object.freeze({describeTransaction,validateTransaction}),issuerPort:Object.freeze({issueIntent,claimConstruction}),sendPort:Object.freeze({commit}),
    cleanupPort:cleanup?Object.freeze({issueIntent:issueCleanupIntent,commit:commitCleanup}):null});
}
