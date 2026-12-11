/** @typedef {import('./kernel.js').Position} Vector */
/** @typedef {Readonly<{movement:Readonly<Vector>,nextVelocity:Readonly<Vector>,view?:Readonly<import('./kernel.js').ControlView>|null}>} PhysicalProposal */
/** @typedef {Readonly<{onGround:boolean|null}>} PhysicalStepState */
/** @typedef {'stale'|'positionUnavailable'|'controlUnavailable'|'notDue'|'positionChanged'|'invalidMotion'|'worldUnknown'} PhysicalStepReason */
/** @typedef {Readonly<{status:'applied'|'unknown',reason:PhysicalStepReason|null,movement:Readonly<Vector>|null,position:Readonly<{x:number,y:number,z:number,yaw:number,pitch:number}>|null,velocity:Readonly<Vector>|null,onGround:boolean|null,stepped:boolean,worldRevision:number|null}>} PhysicalStepResult */
/** @typedef {Readonly<{step:(context:import('./kernel.js').WorldReadContext,collisionContext:import('./block-rules.js').BlockCollisionContext|null)=>PhysicalStepResult,dispose:()=>boolean}>} PlayerPhysicalStepPort */
