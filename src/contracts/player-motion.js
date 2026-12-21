/** @typedef {Readonly<{x:number,y:number,z:number,yaw:number,pitch:number,onGround:boolean}>} MotionPosition */
/** @typedef {Readonly<{name:'position'|'position_look'|'look'|'flying',params:Readonly<Record<string,number|boolean>>}>} MotionPacket */
/** @typedef {Readonly<{name:'entity_action',params:Readonly<{entityId:number,actionId:'start_sprinting'|'stop_sprinting'|'start_sneaking'|'stop_sneaking'|'start_riding_jump'|'stop_riding_jump',jumpBoost:number}>}>} MotionEntityActionPacket */
/** @typedef {Readonly<{x:number,y:number,z:number,yaw:number,pitch:number,leftPaddle:boolean,rightPaddle:boolean,forward:-1|0|1,turn:-1|0|1,nextForward:-1|0|1,nextTurn:-1|0|1}>} BoatMotionStep */
/** @typedef {Readonly<Pick<BoatMotionStep,'x'|'y'|'z'|'yaw'|'pitch'|'forward'> & {jumpPower?:number}>} HorseMotionStep */
/** @typedef {Readonly<{name:'steer_boat',params:Pick<BoatMotionStep,'leftPaddle'|'rightPaddle'>}>|MotionEntityActionPacket|
 * Readonly<{name:'look',params:Pick<MotionPosition,'yaw'|'pitch'|'onGround'>}>|
 * Readonly<{name:'steer_vehicle',params:Readonly<{sideways:number,forward:number,jump:0}>}>|
 * Readonly<{name:'vehicle_move',params:Pick<BoatMotionStep,'x'|'y'|'z'|'yaw'|'pitch'>}>} VehicleMotionPacket */
/** @typedef {Readonly<{sprinting:boolean,sneaking:boolean}>} MotionStateInput */
/** @typedef {MotionPosition & MotionStateInput} MotionWriteBaseline */
/** @typedef {Readonly<{packet:MotionPacket|null,actions:readonly MotionEntityActionPacket[],packets:readonly (MotionEntityActionPacket|MotionPacket|VehicleMotionPacket)[],signal:AbortSignal,deadlineMonoMs:number}>} MotionSubmission */
/** @typedef {Readonly<{status:'accepted',backpressured:boolean}>} MotionWriteAcceptance */
/** @typedef {import('./physics-context.js').PhysicsReadContext} PhysicsContext */
/** @typedef {Readonly<{
 * observe:(context:PhysicsContext)=>MotionWriteBaseline|null,
 * capture:(context:PhysicsContext,onGround:boolean|null,stateInput:MotionStateInput|undefined,inputCurrent:()=>boolean)=>object|null,
 * captureControls:(context:PhysicsContext,release:MotionStateInput,inputCurrent:()=>boolean)=>object|null,
 * captureHorse:(context:PhysicsContext,step:HorseMotionStep,inputCurrent:()=>boolean,validUntilMonoMs?:number)=>object|null,
 * captureBoat:(context:PhysicsContext,step:BoatMotionStep,inputCurrent:()=>boolean,validUntilMonoMs?:number)=>object|null
 * }>} MotionSampleIssuer */
/** @typedef {Readonly<{read:(sample:unknown)=>MotionSubmission|null,commit:(sample:unknown,writeNow:()=>MotionWriteAcceptance)=>MotionWriteAcceptance}>} MotionSampleReader */
export {};
