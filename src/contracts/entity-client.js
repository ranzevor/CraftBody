/** @typedef {import('./kernel.js').Position} EntityClientPosition */
/** @typedef {Readonly<{entityId:number,incarnation:number,type:string,position:Readonly<EntityClientPosition>|null,rotation:Readonly<{yaw:number,pitch:number}>|null,bounds:import('./block-rules.js').CollisionBox|null,possiblePickBounds?:import('./block-rules.js').CollisionBox|null,vehicleId:number|null,passengers:readonly number[],rootVehicleId:number,locallyControlled:boolean,collisionEligible:boolean,armorStandMarker?:boolean,bodyReason:'ridingBodyUnavailable'|'localBodyUnavailable'|null,peek:number|null,rawPeek:number|null,attachFace:number|null,scale:number|null,health:number|null,lerpSteps:number}>} EntityClientRecord */
/** @typedef {Readonly<{binding:import('./world-state.js').WorldBinding,revision:number,lastSequence:number,ticks:number,localVehicleId:number|null,entities:readonly EntityClientRecord[]}>} EntityClientSnapshot */
/** @typedef {Readonly<{snapshot:()=>EntityClientSnapshot,isRevisionCurrent:(revision:number)=>boolean,readSnapshot:(context:import('./kernel.js').WorldReadContext)=>import('./kernel.js').Observation<EntityClientSnapshot,import('./world-state.js').WorldBinding>,tick:()=>Readonly<{revision:number,ticks:number}>}>} EntityClientPort */
/** @typedef {import('./entity-network.js').EntityNetworkOptions & {localEntityId:number,math:Readonly<{sin:(value:number)=>number}>,shulkerSupplier:readonly Readonly<{key:string,base:number}>[]}} EntityClientOptions */
export class EntityClientError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='EntityClientError';this.code=code;}
}
