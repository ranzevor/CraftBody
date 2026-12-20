/** 1.21.1 Entity.move 对水平分量采用 Mth.equal(double,double)，阈值由 float 扩宽。
 * 位移裁剪、台阶候选和竖直碰撞各自保留原有精度。
 * @param {number} requested @param {number} resolved */
export function horizontalAxisBlocked(requested,resolved){
  return Math.abs(requested-resolved)>=Math.fround(1e-5);
}

export const movementCollisionLimits=Object.freeze({maxShapes:4096,maxBoxes:65536,maxCoordinates:4096,maxWork:1048576});
/** @typedef {import('./block-rules.js').CollisionBox} CollisionBox */
/** @typedef {Readonly<{x:readonly number[],y:readonly number[],z:readonly number[]}>} VoxelCoordinates */
/** @typedef {Readonly<{coordinates:VoxelCoordinates,boxes:readonly CollisionBox[]}>} CollisionShape */
/** @typedef {Readonly<{bounds:CollisionBox,movement:Readonly<import('./kernel.js').Position>,shapes:readonly CollisionShape[],stepShapes:readonly CollisionShape[],stepHeight:number,onGround:boolean}>} MovementCollisionInput */
/** @typedef {Readonly<{movement:Readonly<import('./kernel.js').Position>|null,bounds:CollisionBox|null,reason:null|'queryLimit',stepped:boolean,work:number}>} MovementCollisionResult */
/** @typedef {Readonly<{resolve:(input:MovementCollisionInput)=>MovementCollisionResult}>} VoxelMovementPort */
