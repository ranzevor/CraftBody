export {};

/** @typedef {{ x: number, y: number, z: number }} Position */
/** @typedef {{ nowMonoMs: () => number, nowNativeNanos?: () => bigint, waitUntil: (deadlineMonoMs:number, signal?:AbortSignal) => Promise<void>, scheduleAt: (deadlineMonoMs:number, callback:()=>void) => (()=>void) }} ClockPort */
/** @typedef {{ sessionRef:string, epoch:number, dimensionEpoch:number, executionGeneration:number }} SessionScope */
/** @typedef {Readonly<SessionScope & {signal:AbortSignal,clock:ClockPort,deadlineMonoMs:number}>} WorldReadContext */
/** @typedef {'idle'|'connecting'|'synchronizing'|'waitingRespawn'|'ready'|'closing'|'isolated'|'disposed'} SessionState */
/** @typedef {SessionScope & {state:SessionState, gameVersion:'1.21.1', dimensionRef:string|null, isolated:boolean}} SessionSnapshot */
/** @typedef {{botRef:string, permissions:readonly string[]}} AuthorizationScope */
/** @typedef {SessionScope & {contextRef:string, operationRef:string, parentContextRef:string|null, authorizationScope:AuthorizationScope, signal:AbortSignal, clock:ClockPort, deadlineMonoMs:number, operationDeadlineMonoMs:number}} ActionContext */
/** @typedef {{contextRef:string, sessionRef:string, signal:AbortSignal, clock:ClockPort, deadlineMonoMs:number}} LifecycleContext */
/** @typedef {{contextRef:string, sessionRef:string, operationRef:string, epoch:number, dimensionEpoch:number, signal:AbortSignal, clock:ClockPort, cleanupDeadlineMonoMs:number}} CleanupContext */
/** @typedef {{valid:true}|{valid:false,reason:string}} ContextValidationResult */
/** @typedef {null|'uninitialized'|'unloaded'|'unobservable'|'outOfBounds'|'stale'} ObservationReason */
/** @template T,C=unknown @typedef {{value:T|null, reason:ObservationReason, coverage:C|null, stateRevision:number, sampledMonoMs:number, epoch:number, dimensionEpoch:number}} Observation */
/** @typedef {{validFromMonoMs:number,validUntilMonoMs:number,continuityRef:string}} PositionCoverage */
/** @typedef {Observation<Position,PositionCoverage>} PositionObservation */
/** @typedef {{txnRef:object,kind:'dig'|'place',context:ActionContext,lease:object,targetRef:string,targetRevision:number,acceptedMonoMs:number,hardDeadlineMonoMs:number}} WorkTransaction */
/** @typedef {'motion'|'view'|'hand'|'equipment'|'itemUse'|'window'|'terrain'|'chat'|'wake'|'dismount'} ControlResource */
/** @typedef {'forward'|'back'|'left'|'right'|'jump'|'sprint'|'sneak'} ControlKey */
/** @typedef {Readonly<Record<ControlKey,boolean>>} ControlKeys */
/** @typedef {{yaw:number,pitch:number}} ControlView */
/** @typedef {{keys:ControlKeys,view?:ControlView|null,frameRevision:number,validUntilMonoMs:number}} ControlFrame */
/** @typedef {'granted'|'revoking'|'released'} LeaseState */
/** @typedef {Readonly<SessionScope & {leaseRef:string,ownerOperationRef:string,resources:readonly ControlResource[],leaseRevision:number,expiresAtMonoMs:number,state:LeaseState}>} ControlLease */
/** @typedef {Readonly<{context:ActionContext,lease:ControlLease,resources:readonly ControlResource[]}>} ControlContributor */
/** @typedef {Readonly<{holdRef:string,ownerRef:string,resources:readonly ControlResource[]}>} SafetyHold */
/** @typedef {{status:'granted',lease:ControlLease}|{status:'accepted'|'released'}|{status:'conflict'|'expired'|'rejected'|'isolated'|'timeout',reason:string}} ControlResult */
