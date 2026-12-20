/** @typedef {Readonly<{minX:number,minY:number,minZ:number,maxX:number,maxY:number,maxZ:number}>} CollisionBox */
/** @typedef {Readonly<{kind:'water'|'lava',amount:number,falling:boolean,source:boolean}>} BlockFluidRule */
/** @typedef {Readonly<{stateId:number,blockId:number,defaultStateId:number,name:string,properties:Readonly<Record<string,string>>,isAir:boolean,hardness:number,resistance:number,diggable:boolean,material:string,harvestTools:readonly number[],drops:readonly number[],fluid:BlockFluidRule|null,observationShape?:readonly CollisionBox[],slabType?:'bottom'|'top'|'double',collisionFamily:'static'|'offset'|'scaffolding'|'powderSnow'|'liquid'|'blockEntity'}>} BlockStateRule */
/** @typedef {Readonly<{entityBottom:number|null,descending:boolean|null,fallDistance:number|null,canWalkOnPowderSnow:boolean|null,canStandOnWater:boolean|null,canStandOnLava:boolean|null,aboveFluidKind?:'water'|'lava'|null,blockEntityShape?:readonly CollisionBox[]|null}>} BlockCollisionContext */
/** @typedef {Readonly<{boxes:readonly CollisionBox[]|null,coordinates:import('./movement-collision.js').VoxelCoordinates|null,reason:null|'contextUnavailable'|'blockEntityShapeUnavailable'}>} BlockCollisionShape */
/** @typedef {Readonly<{gameVersion:'1.21.1',protocolVersion:767,stateCount:number,blockCount:number,stateById:(stateId:number)=>BlockStateRule,stateByName?:(name:string)=>BlockStateRule|null,propertiesByName?:(name:string)=>Readonly<Record<string,readonly string[]>>|null,collisionAt:(stateId:number,position:import('./kernel.js').Position,context:BlockCollisionContext|null)=>BlockCollisionShape}>} BlockRulesPort */

export class BlockRulesError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='BlockRulesError';this.code=code;}
}
