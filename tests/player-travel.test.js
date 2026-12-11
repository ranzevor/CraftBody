import test from 'node:test';
import assert from 'node:assert/strict';
import { playerMovementInput, relativePlayerInput, jumpPlayerVelocity, preparePlayerTravel, finishPlayerTravel, minecraftSin, minecraftCos } from '../src/physics/playerTravel.js';

/** @param {Partial<import('../src/contracts/player-dynamics.js').PlayerTravelInput>} [change] */
function state(change={}) {
  return {velocity:{x:0,y:0,z:0},input:{x:0,y:0,z:1},yaw:0,pitch:0,medium:/** @type {const} */('air'),onGround:true,
    sprinting:false,flying:false,passenger:false,swimming:false,gliding:false,slowFalling:false,dolphinsGrace:false,climbing:false,
    scaffolding:false,shiftDown:false,jumping:false,powderSnowWalkable:false,fluidAbove:false,discardFriction:false,noGravity:false,
    gravity:0.08,speed:Math.fround(0.1),flyingSpeed:Math.fround(0.05),blockFriction:Math.fround(0.6),waterEfficiency:0,
    fluidHeight:1,eyeHeight:Math.fround(1.62),levitation:null,...change};
}
/** @param {ReturnType<typeof preparePlayerTravel>} plan @param {Partial<import('../src/contracts/player-dynamics.js').PlayerTravelCollision>} [change] */
function finish(plan,change={}) { return finishPlayerTravel(plan,{velocity:plan.movement,horizontalCollision:false,previousY:1,canStepOut:()=>false,climbing:false,powderSnowWalkable:false,chunkLoaded:true,positionY:1,minY:0,...change}); }
/** @param {number} actual @param {number} expected */
function close(actual,expected) { assert.ok(Math.abs(actual-expected)<1e-12,actual+' != '+expected); }

test('玩家按键相反方向相消，潜行与使用物品按float顺序缩放一次', () => {
  const keys = { forward: true, back: false, left: true, right: false, jump: false, sprint: false, sneak: false };
  const options = { movingSlowly: false, sneakingSpeed: 0.3, usingItem: false, passenger: false };
  assert.deepEqual(playerMovementInput(keys, options), { x: Math.fround(0.98), y: 0, z: Math.fround(0.98) });
  assert.deepEqual(playerMovementInput({ ...keys, back: true, right: true }, options), { x: 0, y: 0, z: 0 });
  assert.equal(playerMovementInput({ ...keys, forward: false, back: true }, options).z, -Math.fround(0.98));
  const slow = Math.fround(Math.fround(0.3) * Math.fround(0.98));
  assert.equal(playerMovementInput(keys, { ...options, movingSlowly: true }).z, slow);
  const using = Math.fround(Math.fround(Math.fround(0.3) * Math.fround(0.2)) * Math.fround(0.98));
  assert.equal(playerMovementInput(keys, { ...options, movingSlowly: true, usingItem: true }).z, using);
  assert.equal(playerMovementInput(keys, { ...options, movingSlowly: true, usingItem: true, passenger: true }).z, slow);
  assert.equal(playerMovementInput(keys, { ...options, movingSlowly: true, sneakingSpeed: 1 }).z, Math.fround(0.98));
  for (const sneakingSpeed of [-0.01, 1.01, NaN]) assert.throws(() => playerMovementInput(keys, { ...options, sneakingSpeed }), /潜行速度/);
  assert.throws(() => playerMovementInput(/** @type {any} */({ ...keys, jump: 1 }), options), /完整按键/);
});

test('相对输入采用原生float正弦表和double单位化，小幅输入保持幅度',()=>{
  assert.equal(minecraftSin(0),0);assert.equal(minecraftCos(0),1);
  assert.deepEqual(relativePlayerInput({x:0,y:0,z:0.0001},0.1,0),{x:0,y:0,z:0});
  close(relativePlayerInput({x:0,y:0,z:0.5},0.1,0).z,0.05000000074505806);
  const diagonal=relativePlayerInput({x:1,y:0,z:1},0.1,0);
  close(diagonal.x,Math.fround(0.1)/Math.sqrt(2));close(diagonal.z,diagonal.x);
  close(relativePlayerInput({x:0,y:0,z:1},0.1,90).x,-Math.fround(0.1));
  assert.equal(relativePlayerInput({x:1.23,y:0.4,z:0.82},1,0).x,0.8031670989403099);
});

test('跳跃覆盖原竖直速度，冲刺和药水按原生顺序加速',()=>{
  const velocity={x:0,y:0.8,z:0};
  const plain=jumpPlayerVelocity(velocity,{strength:0.42,factor:1,boostAmplifier:null,sprinting:false,yaw:0});
  assert.equal(plain.y,Math.fround(0.42));
  const boosted=jumpPlayerVelocity(velocity,{strength:0.42,factor:1,boostAmplifier:1,sprinting:true,yaw:0});
  assert.equal(boosted.y,Math.fround(Math.fround(0.42)+Math.fround(Math.fround(0.1)*2)));
  assert.equal(boosted.z,0.2);
  assert.deepEqual(jumpPlayerVelocity(velocity,{strength:0,factor:1,boostAmplifier:null,sprinting:true,yaw:0}),velocity);
});

test('普通地面先移动，碰撞后再施加重力与阻尼',()=>{
  const plan=preparePlayerTravel(state());
  assert.equal(plan.phase,'air');assert.equal(plan.movement.z,Math.fround(0.1));
  const next=finish(plan,{velocity:{x:0,y:0,z:plan.movement.z}});
  close(next.z,0.0546000071555377);close(next.y,-0.0784000015258789);
  assert.throws(()=>finish(plan),/已消费/);
  const air=preparePlayerTravel(state({onGround:false,sprinting:true}));
  assert.equal(air.movement.z,Math.fround(0.025999999));
});

test('水和浅深熔岩分别应用阻尼、下落稳定与台阶出口',()=>{
  const water=preparePlayerTravel(state({medium:'water',input:{x:0,y:0,z:0}}));
  assert.equal(finish(water).y,-0.005);
  const shallow=preparePlayerTravel(state({medium:'lava',fluidHeight:0.4,input:{x:0,y:0,z:0}}));
  assert.equal(finish(shallow).y,-0.025);
  const deep=preparePlayerTravel(state({medium:'lava',fluidHeight:0.5,input:{x:0,y:0,z:0}}));
  assert.equal(finish(deep).y,-0.02);
  const exit=preparePlayerTravel(state({medium:'water'}));
  /** @type {import('../src/contracts/player-dynamics.js').Vector[]} */ const queries=[];
  assert.equal(finish(exit,{horizontalCollision:true,canStepOut:offset=>{queries.push(offset);return true;}}).y,Math.fround(0.3));
  assert.equal(queries.length,1);close(queries[0].y,Math.fround(0.6)-0.005);
  const sprint=preparePlayerTravel(state({medium:'water',sprinting:true,input:{x:0,y:0,z:0}}));
  assert.equal(finish(sprint).y,0);
});

test('流体出口偏移保持碰撞后阻尼与世界绝对Y的原生运算次序',()=>{
  const plan=preparePlayerTravel(state({medium:'water',sprinting:true}));
  /** @type {import('../src/contracts/player-dynamics.js').Vector[]} */ const offsets=[];
  finish(plan,{velocity:{x:0,y:0.01/Math.fround(0.8),z:0},horizontalCollision:true,previousY:63.9,positionY:64,
    canStepOut:value=>{offsets.push(value);return false;}});
  assert.equal(offsets.length,1);assert.equal(offsets[0].y,0.5100000238418545);
});

test('水中效率、海豚、缓降、漂浮和飞行分别消费对应状态',()=>{
  const efficient=preparePlayerTravel(state({medium:'water',waterEfficiency:1}));
  assert.equal(efficient.movement.z,0.09999999403953552);
  close(finish(efficient).z,0.09999999403953552*Math.fround(0.54600006));
  const dolphin=preparePlayerTravel(state({medium:'water',dolphinsGrace:true}));
  close(finish(dolphin).z,Math.fround(0.02)*Math.fround(0.96));
  assert.equal(finish(preparePlayerTravel(state({medium:'water',slowFalling:true,input:{x:0,y:0,z:0}}))).y,-0.003);
  close(finish(preparePlayerTravel(state({medium:'water',slowFalling:true,velocity:{x:0,y:-0.1,z:0},input:{x:0,y:0,z:0}}))).y,-0.1*Math.fround(0.8)-0.000625);
  close(finish(preparePlayerTravel(state({levitation:2,velocity:{x:0,y:0.2,z:0}}))).y,0.19*Math.fround(0.98));
  const flight=preparePlayerTravel(state({medium:'water',onGround:false,flying:true,velocity:{x:0,y:0.4,z:0}}));
  assert.equal(flight.phase,'air');assert.equal(flight.movement.z,Math.fround(0.05));assert.equal(finish(flight).y,0.24);
});

test('游泳调Y后再判缓降，未加载区块下落按客户端位置分支',()=>{
  const down=preparePlayerTravel(state({swimming:true,slowFalling:true,pitch:90,velocity:{x:0,y:0.001,z:0}}));
  close(finish(down).y,(-0.084085-0.01)*Math.fround(0.98));
  const up=preparePlayerTravel(state({swimming:true,slowFalling:true,pitch:-90,jumping:true,velocity:{x:0,y:-0.001,z:0}}));
  close(finish(up).y,(0.05906-0.08)*Math.fround(0.98));
  close(finish(preparePlayerTravel(state()),{chunkLoaded:false,positionY:1,minY:0}).y,-0.1*Math.fround(0.98));
  assert.equal(finish(preparePlayerTravel(state()),{chunkLoaded:false,positionY:0,minY:0}).y,0);
});

test('攀爬与滑翔保持阶段顺序，方块响应由碰撞后速度给出',()=>{
  const climb=preparePlayerTravel(state({climbing:true,shiftDown:true,velocity:{x:1,y:-1,z:0}}));
  assert.equal(climb.movement.x,Math.fround(0.15));assert.equal(climb.movement.y,0);
  const climbed=finish(climb,{velocity:{x:0,y:0,z:0},horizontalCollision:true,climbing:true});
  close(climbed.y,(0.2-0.08)*Math.fround(0.98));
  const flight=preparePlayerTravel(state({gliding:true,onGround:false,velocity:{x:0,y:0,z:1}}));
  assert.equal(flight.phase,'gliding');close(flight.movement.y,-0.018*Math.fround(0.98));
  assert.deepEqual(finish(flight,{velocity:{x:0,y:0,z:0.2}}),{x:0,y:0,z:0.2});
});
