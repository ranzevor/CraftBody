export const movementCollisionLimits=Object.freeze({maxShapes:4096,maxBoxes:65536,maxCoordinates:4096,maxWork:1048576});
/** @typedef {import('./block-rules.js').CollisionBox} CollisionBox */
/** @typedef {Readonly<{x:readonly number[],y:readonly number[],z:readonly number[]}>} VoxelCoordinates */
/** @typedef {Readonly<{coordinates:VoxelCoordinates,boxes:readonly CollisionBox[]}>} CollisionShape */
/** @typedef {Readonly<{bounds:CollisionBox,movement:Readonly<import('./kernel.js').Position>,shapes:readonly CollisionShape[],stepShapes:readonly CollisionShape[],stepHeight:number,onGround:boolean}>} MovementCollisionInput */
/** @typedef {Readonly<{movement:Readonly<import('./kernel.js').Position>|null,bounds:CollisionBox|null,reason:null|'queryLimit',stepped:boolean,work:number}>} MovementCollisionResult */
/** @typedef {Readonly<{resolve:(input:MovementCollisionInput)=>MovementCollisionResult}>} VoxelMovementPort */
