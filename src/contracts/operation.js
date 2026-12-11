/** @typedef {import('./kernel.js').ActionContext} ActionContext */
/** @typedef {import('./kernel.js').CleanupContext} CleanupContext */
/** @typedef {import('./kernel.js').AuthorizationScope} AuthorizationScope */
/** @typedef {Readonly<{effectRef:object,description:Readonly<{kind:'motion'|'view'|'dig'|'place'|'equipment'|'itemUse'|'window'|'interact',targetRef:string|null}>,change:Readonly<{objectRef:string,stateRevision:number}>}>} ConfirmedEffect */
/** @typedef {Readonly<{effectRef:object,description:Readonly<{kind:'motion'|'view'|'dig'|'place'|'equipment'|'itemUse'|'window'|'interact',targetRef:string|null}>,submission:'accepted'|'uncertain'}>} UnknownEffect */
/** @typedef {Readonly<{status:'settled'|'isolated'|'timeout',releasedResources:readonly object[],confirmedChanges:readonly ConfirmedEffect[]|null,unknownEffects:readonly UnknownEffect[]|null,issues:readonly Readonly<{code:string,resource?:object}>[]}>} OperationCleanupResult */
/** @typedef {{begin:(scope:AuthorizationScope,budgetMs:number,notAfterMonoMs?:number)=>ActionContext,register:(context:ActionContext,disposer:(cleanup:CleanupContext)=>unknown)=>unknown,settle:(context:ActionContext)=>Promise<OperationCleanupResult>}} OperationScopePort */
/** @typedef {{validate:(context:ActionContext)=>import('./kernel.js').ContextValidationResult,cancel:(operationRef:string,reason:string)=>boolean}} ContextValidationPort */
export class ActionAdmissionError extends Error {
 /** @param {'notReady'|'disposed'} code @param {string} message */
 constructor(code,message){super(message);this.name='ActionAdmissionError';this.code=code;}
}
