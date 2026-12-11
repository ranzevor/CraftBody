/** @typedef {Readonly<{kind:'water'|'lava',typeId:1|2|3|4,amount:number,source:boolean,falling:boolean,ownHeight:number}>} MotionFluid */
/** @typedef {Readonly<{friction:number,speedFactor:number,jumpFactor:number,blocksMotion:boolean,ice:boolean,fluid:MotionFluid|null,sturdyFaces:readonly boolean[]|null}>} BlockMotionRule */
/** @typedef {Readonly<{gameVersion:'1.21.1',protocolVersion:767,dataVersion:3955,stateCount:26684,stateById:(stateId:number)=>BlockMotionRule}>} BlockMotionData */
/** @typedef {'stale'|'uninitialized'|'unloaded'|'outOfBounds'|'queryLimit'|'blockSupportUnavailable'} FluidQueryReason */
/** @typedef {Readonly<{position:Readonly<import('./kernel.js').Position>,stateId:number,rule:BlockMotionRule,height:number,flow:Readonly<import('./kernel.js').Position>}>} FluidCell */
/** @template Cell @typedef {Readonly<{status:'calculated'|'unknown',cell:Cell|null,binding:import('./world-state.js').WorldBinding|null,stateRevision:number|null,reason:FluidQueryReason|null,isCurrent:()=>boolean}>} FluidObservation */
/** @typedef {FluidObservation<FluidCell>} FluidCellResult */
/** @typedef {FluidObservation<Omit<FluidCell,'flow'>>} FluidHeightResult */
/** @typedef {Readonly<{bounds:import('./block-rules.js').CollisionBox,velocity:Readonly<import('./kernel.js').Position>,fluidTypeIds:readonly number[],pushAllowed:boolean,flowFactor:number,player:boolean}>} FluidContactInput */
/** @typedef {Readonly<{status:'calculated'|'unknown',touching:boolean|null,depth:number|null,flowCount:number|null,velocity:Readonly<import('./kernel.js').Position>|null,push:Readonly<import('./kernel.js').Position>|null,binding:import('./world-state.js').WorldBinding|null,stateRevision:number|null,reason:FluidQueryReason|null,isCurrent:()=>boolean}>} FluidContactResult */
/** @typedef {Readonly<{binding:import('./world-state.js').WorldBinding,stateRevision:number,supported:boolean|null,isCurrent:()=>boolean}>} SupportFaceSnapshot */
/** @typedef {{world:Pick<import('./world-state.js').ChunkWorldReadPort,'readDimension'|'readBlock'|'hasColumn'>,physics:BlockMotionData,clock:import('./kernel.js').ClockPort,readSupportFace?:(position:import('./kernel.js').Position,direction:number,context:import('./kernel.js').WorldReadContext)=>SupportFaceSnapshot,maxCells?:number}} FluidEnvironmentOptions */
/** @typedef {Readonly<{query:(position:import('./kernel.js').Position,context:import('./kernel.js').WorldReadContext)=>FluidCellResult,queryHeight:(position:import('./kernel.js').Position,context:import('./kernel.js').WorldReadContext)=>FluidHeightResult,queryContact:(input:FluidContactInput,context:import('./kernel.js').WorldReadContext)=>FluidContactResult}>} FluidEnvironmentPort */
/** @typedef {(options:FluidEnvironmentOptions)=>FluidEnvironmentPort} FluidEnvironmentFactory */
export class FluidEnvironmentError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='FluidEnvironmentError';this.code=code;}
}
