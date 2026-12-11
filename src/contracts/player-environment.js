/** @typedef {Readonly<import('./kernel.js').Position>} Vector */
/** @typedef {import('./block-rules.js').CollisionBox} Bounds */
/** @typedef {import('./kernel.js').WorldReadContext} ReadContext */
/** @typedef {'stale'|'uninitialized'|'unloaded'|'outOfBounds'|'queryLimit'|'tagsUnavailable'|'blockSupportUnavailable'|'positionUnavailable'|'supportUnavailable'|'fallDistanceUnavailable'|'descendingUnavailable'|'equipmentUnavailable'|'dimensionPropertiesUnavailable'|'qualificationUnavailable'|'attributeUnavailable'|'contextUnavailable'|'blockEntityShapeUnavailable'|'collisionPrecisionUnavailable'} PlayerEnvironmentReason */
/** @typedef {Readonly<{position:Vector,stateId:number,name:string,properties:Readonly<Record<string,string>>}>} EnvironmentBlock */
/** @typedef {Readonly<{touching:boolean,depth:number,push:Vector}>} PlayerFluidContact */
/** @typedef {'slime'|'bed'|'honey'|'cobweb'|'sweetBerryBush'|'powderSnow'|'bubbleColumn'} BlockResponseKind */
/** @typedef {Readonly<{kind:BlockResponseKind,position:Vector,stateId:number}>} PendingBlockResponse */
/** 普通地表与流体信息已计算时，pendingResponses仍由实体物理所有者逐项处理。
 * @typedef {Readonly<{position:Vector,bounds:Bounds,velocity:Vector,friction:number,rawSpeedFactor:number,speedFactor:number,jumpFactor:number,
 * currentBlock:EnvironmentBlock,movementBlock:EnvironmentBlock,legacyBlock:EnvironmentBlock,
 * currentFluid:import('./block-motion.js').MotionFluid|null,aboveFluid:import('./block-motion.js').MotionFluid|null,
 * water:PlayerFluidContact,lava:PlayerFluidContact,medium:'air'|'water'|'lava',fluidHeight:number,fluidAbove:boolean,
 * climbing:boolean,scaffolding:boolean,inPowderSnow:boolean,powderSnowWalkable:boolean,
 * collisionContext:import('./block-rules.js').BlockCollisionContext,pendingResponses:readonly PendingBlockResponse[]}>} PlayerEnvironmentSnapshot */
/** supportingBlockPos=null表示当前实体明确没有支撑记录；碰撞后重查须将applyFluidPush设为false。
 * @typedef {Readonly<{fallDistance:number|null,descending:boolean|null,leatherBoots:boolean|null,ultrawarm:boolean|null,
 * supportingBlockPos:Vector|null,applyFluidPush:boolean,isCurrent:()=>boolean,
 * position?:Vector,bounds?:Bounds,velocity?:Vector,gliding?:boolean}>} PlayerEnvironmentInput */
/** @typedef {Readonly<{status:'calculated'|'unknown',value:PlayerEnvironmentSnapshot|null,binding:import('./world-state.js').WorldBinding|null,stateRevision:number|null,reason:PlayerEnvironmentReason|null,detail:string|null,isCurrent:()=>boolean}>} PlayerEnvironmentResult */
/** @typedef {Readonly<{status:'calculated'|'unknown',value:boolean|null,binding:import('./world-state.js').WorldBinding|null,stateRevision:number|null,reason:PlayerEnvironmentReason|null,detail:string|null,isCurrent:()=>boolean}>} PlayerLiquidResult */
/** bounds为调用方按当前落地阶段构造的支撑薄片，position为玩家脚部坐标。
 * @typedef {Readonly<{position:Vector,bounds:Bounds,collisionContext:import('./block-rules.js').BlockCollisionContext|null}>} PlayerSupportInput */
/** calculated且value=null表示当前薄片没有支撑候选。
 * @typedef {Readonly<{status:'calculated'|'unknown',value:Vector|null,binding:import('./world-state.js').WorldBinding|null,stateRevision:number|null,reason:PlayerEnvironmentReason|null,detail:string|null,isCurrent:()=>boolean}>} PlayerSupportResult */
/** @typedef {Pick<import('./world-state.js').ChunkWorldReadPort,'readDimension'|'readBlock'> & Readonly<{
 * readTag:(query:import('./server-tags.js').TagQuery,context:ReadContext)=>import('./server-tags.js').TagReadResult,
 * readFluidContact:(input:import('./block-motion.js').FluidContactInput,context:ReadContext)=>import('./block-motion.js').FluidContactResult}>} PlayerEnvironmentWorldPort */
/** @typedef {Readonly<{world:PlayerEnvironmentWorldPort,physics:import('./block-motion.js').BlockMotionData,rules:import('./block-rules.js').BlockRulesPort,
 * clock:import('./kernel.js').ClockPort,validateRead:(context:ReadContext)=>boolean,maxCells?:number}>} PlayerEnvironmentOptions */
/** @typedef {Readonly<{query:(player:import('./player-entity.js').PlayerEntitySnapshot,context:import('./physics-context.js').PhysicsReadContext,input:PlayerEnvironmentInput)=>PlayerEnvironmentResult,
 * queryLiquid:(bounds:Bounds,context:ReadContext)=>PlayerLiquidResult,querySupport:(input:PlayerSupportInput,context:ReadContext)=>PlayerSupportResult}>} PlayerEnvironmentPort */
export {};
