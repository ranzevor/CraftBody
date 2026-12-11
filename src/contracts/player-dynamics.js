/** @typedef {Readonly<import('./kernel.js').Position>} Vector */
/** 输入已完成玩家按键缩放，speed已包含服务器属性与冲刺修饰。
 * @typedef {Readonly<{velocity:Vector,input:Vector,yaw:number,pitch:number,medium:'air'|'water'|'lava',onGround:boolean,
 * sprinting:boolean,flying:boolean,passenger:boolean,swimming:boolean,gliding:boolean,slowFalling:boolean,dolphinsGrace:boolean,
 * climbing:boolean,scaffolding:boolean,shiftDown:boolean,jumping:boolean,powderSnowWalkable:boolean,fluidAbove:boolean,
 * discardFriction:boolean,noGravity:boolean,gravity:number,speed:number,flyingSpeed:number,blockFriction:number,
 * waterEfficiency:number,fluidHeight:number,eyeHeight:number,levitation:number|null}>} PlayerTravelInput */
/** @typedef {Readonly<{movement:Vector,phase:'air'|'water'|'lava'|'gliding'}>} PlayerTravelPlan */
/** velocity为世界碰撞、方块碰撞响应及地表减速处理后的速度。
 * @typedef {Readonly<{velocity:Vector,horizontalCollision:boolean,previousY:number,canStepOut:(offset:Vector)=>boolean,
 * climbing:boolean,powderSnowWalkable:boolean,chunkLoaded:boolean,positionY:number,minY:number}>} PlayerTravelCollision */
export {};
