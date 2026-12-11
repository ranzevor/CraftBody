/** @typedef {Readonly<{x:number,y:number,z:number,yaw:number,pitch:number,onGround:boolean}>} MotionPosition */
/** @typedef {Readonly<{name:'position'|'position_look'|'look'|'flying',params:Readonly<Record<string,number|boolean>>}>} MotionPacket */
/** @typedef {Readonly<{name:'entity_action',params:Readonly<{entityId:number,actionId:'start_sprinting'|'stop_sprinting'|'start_sneaking'|'stop_sneaking',jumpBoost:0}>}>} MotionEntityActionPacket */
/** @typedef {Readonly<{sprinting:boolean,sneaking:boolean}>} MotionStateInput */
/** @typedef {MotionPosition & MotionStateInput} MotionWriteBaseline */
/** @typedef {Readonly<{packet:MotionPacket|null,actions:readonly MotionEntityActionPacket[],packets:readonly (MotionEntityActionPacket|MotionPacket)[],signal:AbortSignal,deadlineMonoMs:number}>} MotionSubmission */
/** @typedef {Readonly<{status:'accepted',backpressured:boolean}>} MotionWriteAcceptance */
/** @typedef {Readonly<{observe:(context:import('./physics-context.js').PhysicsReadContext)=>MotionWriteBaseline|null,capture:(context:import('./physics-context.js').PhysicsReadContext,onGround:boolean|null,stateInput:MotionStateInput|undefined,inputCurrent:()=>boolean)=>object|null,captureControls:(context:import('./physics-context.js').PhysicsReadContext,release:MotionStateInput,inputCurrent:()=>boolean)=>object|null}>} MotionSampleIssuer */
/** @typedef {Readonly<{read:(sample:unknown)=>MotionSubmission|null,commit:(sample:unknown,writeNow:()=>MotionWriteAcceptance)=>MotionWriteAcceptance}>} MotionSampleReader */
export {};
