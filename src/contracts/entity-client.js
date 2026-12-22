/** @typedef {import('./kernel.js').Position} EntityClientPosition */
/** @typedef {Readonly<{speed:number|null,jumpStrength:number|null,scale:number|null,width:number|null,height:number|null,gravity:number,stepHeight:number,
 * adult:boolean,tamed:boolean,saddled:boolean,healthy:boolean,standing:boolean,eating:boolean,rearing:boolean,
 * visible:boolean,rideEligible:boolean,eligible:boolean,metadataValid:boolean,requiresTame?:boolean,dashing?:boolean,poseChangeTick?:bigint|null}>} HorseState */
/** @typedef {Readonly<{entityId:number,incarnation:number,type:string,position:Readonly<EntityClientPosition>|null,rotation:Readonly<{yaw:number,pitch:number}>|null,bounds:import('./block-rules.js').CollisionBox|null,possiblePickBounds?:import('./block-rules.js').CollisionBox|null,vehicleId:number|null,passengers:readonly number[],rootVehicleId:number,locallyControlled:boolean,collisionEligible:boolean,armorStandMarker?:boolean,bodyReason:'ridingBodyUnavailable'|'localBodyUnavailable'|null,peek:number|null,rawPeek:number|null,attachFace:number|null,horse?:HorseState,scale:number|null,health:number|null,lerpSteps:number}>} EntityClientRecord */
/** @typedef {Readonly<{binding:import('./world-state.js').WorldBinding,revision:number,lastSequence:number,ticks:number,localVehicleId:number|null,vehicleUpdates?:VehicleUpdates,entities:readonly EntityClientRecord[]}>} EntityClientSnapshot */
/** @typedef {Readonly<{entityId:number,incarnation:number,sequence:number,afterDeparture?:number}>} Ride */
/** @typedef {Readonly<{position:Readonly<EntityClientPosition>|null,target:Readonly<EntityClientPosition>|null,
 * width:number,height:number}>} NearbyCart */
/** @typedef {Readonly<{sequence:number,position:Readonly<EntityClientPosition>|null,relative?:boolean,nearbyCarts?:readonly NearbyCart[],
 * rotation:Readonly<{yaw:number|null,pitch:number|null}>|null,velocity:Readonly<EntityClientPosition>|null}>} VehicleUpdate */
/** @typedef {Readonly<{control:Ride,discardedThrough:number,updates:readonly VehicleUpdate[]}>} VehicleUpdates */
export const vehicleUpdateLimit=32;

/** ride 是校正发生时持续有效的乘坐关系。驾驶资格另行逐包确认。
 * 未独占时收到的无编号校正只能使旧位置失效。
 * @typedef {Readonly<{ride:Ride,sequence:number,x:number,y:number,z:number,yaw:number,pitch:number}>|
 * Readonly<{ride:Ride,sequence:number,unresolved:true}>} VehicleCorrection */
/** @typedef {Readonly<{ride:Ride|null,departed:Ride|null,sequence:number}>} PassengerState */
/** @typedef {Readonly<{passenger:()=>PassengerState,boatControl:()=>Ride|null,horseControl:()=>Ride|null,snapshot:()=>EntityClientSnapshot,isRevisionCurrent:(revision:number)=>boolean,readSnapshot:(context:import('./kernel.js').WorldReadContext)=>import('./kernel.js').Observation<EntityClientSnapshot,import('./world-state.js').WorldBinding>,tick:()=>Readonly<{revision:number,ticks:number}>}>} EntityClientPort */
/** @typedef {import('./entity-network.js').EntityNetworkOptions & {localEntityId:number,math:Readonly<{sin:(value:number)=>number}>,shulkerSupplier:readonly Readonly<{key:string,base:number}>[]}} EntityClientOptions */
// 1.21.1 的 AbstractMinecart 子类共用车体和轨道插值。是否能乘坐由各动作独立判断。
const carts=new Set(['minecart','chest_minecart','hopper_minecart','tnt_minecart','furnace_minecart',
  'command_block_minecart','spawner_minecart'].map(type=>'minecraft:'+type));
/** @param {string} name */
export function isMinecartType(name){return carts.has(name);}

export class EntityClientError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='EntityClientError';this.code=code;}
}
