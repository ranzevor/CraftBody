/** @typedef {Readonly<{binding:import('./world-state.js').WorldBinding,stateRevision:number,shapes:readonly import('./movement-collision.js').CollisionShape[]|null,isCurrent:()=>boolean}>} EntityCollisionSnapshot */
/** @typedef {{binding:import('./world-state.js').WorldBinding,world:Pick<import('./world-state.js').ChunkWorldReadPort,'readDimension'>,entities:import('./entity-client.js').EntityClientPort,localEntityId:number,clock:import('./kernel.js').ClockPort}} EntityCollisionOptions */
/** @typedef {Readonly<{query:(bounds:import('./block-rules.js').CollisionBox,context:import('./kernel.js').WorldReadContext)=>EntityCollisionSnapshot}>} EntityCollisionPort */
/** @typedef {(options:EntityCollisionOptions)=>EntityCollisionPort} EntityCollisionFactory */
export {};
