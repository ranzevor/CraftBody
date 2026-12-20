/** @typedef {import('./world-state.js').WorldBinding} EntityWorldBinding */
/** @typedef {Readonly<{typeId:number,name:string,width:number,height:number,fixed:boolean}>} EntityNetworkType */
/** @typedef {Readonly<{gameVersion:'1.21.1',protocolVersion:number,typeCount:number,defaultTypeId:number,typeById:(id:number)=>EntityNetworkType}>} EntityNetworkTypes */
/** @typedef {Readonly<{key:number,type:string,value:unknown,sequence:number,entryOrdinal:number}>} EntityNetworkMetadata */
/** @typedef {Readonly<{entityId:number,incarnation:number,wireTypeId:number,uuid:string|null,type:EntityNetworkType,positionSequence:number,rotationSequence:number|null,targetPosition:Readonly<import('./kernel.js').Position>,deltaBase:Readonly<import('./kernel.js').Position>,rotation:Readonly<{yaw:number|null,pitch:number|null,headYaw:number|null}>|null,velocity:Readonly<import('./kernel.js').Position>|null,onGround:boolean|null,spawnData:number|null,experience:number|null,passengerInput:readonly number[]|null,metadata:readonly EntityNetworkMetadata[],attributeInput:unknown,lastSequence:number}>} EntityNetworkRecord */
/** @typedef {Readonly<{binding:EntityWorldBinding,revision:number,lastSequence:number,entities:readonly EntityNetworkRecord[]}>} EntityNetworkSnapshot */
/** @typedef {Readonly<{sequence:number,changed:boolean,missingCount:number,revision:number}>} EntityNetworkReceipt */
/** @typedef {{binding:EntityWorldBinding,types:EntityNetworkTypes,clock:import('./kernel.js').ClockPort,isCurrent:(binding:EntityWorldBinding)=>boolean,validateRead:(context:import('./kernel.js').WorldReadContext)=>boolean,localEntityId?:number,prepareInput?:(event:EntityNetworkEvent)=>()=>void,maxEntities?:number,maxMetadataNodes?:number,maxMetadataTextBytes?:number}} EntityNetworkOptions */
/** @typedef {Readonly<{binding:EntityWorldBinding,apply:(input:unknown)=>EntityNetworkReceipt,snapshot:()=>EntityNetworkSnapshot,readSnapshot:(context:import('./kernel.js').WorldReadContext)=>import('./kernel.js').Observation<EntityNetworkSnapshot,EntityWorldBinding>,dispose:()=>boolean,clientPort?:import('./entity-client.js').EntityClientPort}>} EntityNetworkPort */
/** @typedef {(options:EntityNetworkOptions)=>EntityNetworkPort} EntityNetworkFactory */
/** @typedef {Readonly<{kind:string,sequence:number,entityId:number|null,passengers:readonly number[]|null,previous:EntityNetworkRecord|null,next:EntityNetworkRecord|null,removed:readonly number[]|null,metadata:readonly EntityNetworkMetadata[],hasDelta:boolean,hasRotation:boolean}>} EntityNetworkEvent */
export class EntityNetworkError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='EntityNetworkError';this.code=code;}
}
