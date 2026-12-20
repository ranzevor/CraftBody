/** @typedef {import('./kernel.js').ActionContext} ActionContext */
/** @typedef {import('./kernel.js').ContextValidationResult} Validity */
/** @typedef {'motion'|'view'|'dig'|'place'|'equipment'|'itemUse'|'window'|'interact'|'chat'|'wake'|'dismount'} EffectKind */
/** @typedef {{kind:EffectKind,targetRef:string|null,expectedRevision:number|null}} EffectSpec */
/** @typedef {Readonly<EffectSpec & {intentRef:string}>} EffectIntent */
/** @typedef {Readonly<{commandRef:string,planGeneration:number,nodeRef:string,kind:'dig'|'place',targetRef:string,expectedRevision:number,deadlineMonoMs:number}>} ConstructionClaim */
/** @typedef {{status:'accepted'|'rejected',reason:string,transactionRef?:object}} SendReceipt */
/** @typedef {{issueIntent:(spec:EffectSpec,context:import('./kernel.js').CleanupContext,claim:object)=>EffectIntent,commit:(intent:EffectIntent,context:import('./kernel.js').CleanupContext,claim:object)=>SendReceipt}} CleanupGameGuardPort */
/** @typedef {{issuerPort:{issueIntent:(spec:EffectSpec,context:ActionContext)=>EffectIntent,claimConstruction:(spec:Omit<ConstructionClaim,'commandRef'>,context:ActionContext)=>ConstructionClaim},transactionPort:{describeTransaction:(transactionRef:object)=>import('./kernel.js').WorkTransaction|null,validateTransaction:(transactionRef:object)=>Validity},sendPort:{commit:(intent:EffectIntent,context:ActionContext,lease:object,claim?:ConstructionClaim)=>SendReceipt},cleanupPort?:CleanupGameGuardPort|null}} GameGuardPort */
