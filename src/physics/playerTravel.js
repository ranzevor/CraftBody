import { readDataRecord } from '../contracts/data-record.js';
import { javaInt32 } from '../contracts/java-numbers.js';

/** @typedef {import('../contracts/player-dynamics.js').Vector} Vector */
/** @typedef {import('../contracts/player-dynamics.js').PlayerTravelInput} Input */
/** @typedef {import('../contracts/player-dynamics.js').PlayerTravelPlan} Plan */
const f = Math.fround;
const sine = Float32Array.from({ length: 65536 }, (_, index) => Math.sin(index * Math.PI * 2 / 65536));
const inputFields = ['velocity', 'input', 'yaw', 'pitch', 'medium', 'onGround', 'sprinting', 'flying', 'passenger', 'swimming', 'gliding',
  'slowFalling', 'dolphinsGrace', 'climbing', 'scaffolding', 'shiftDown', 'jumping', 'powderSnowWalkable', 'fluidAbove',
  'discardFriction', 'noGravity', 'gravity', 'speed', 'flyingSpeed', 'blockFriction', 'waterEfficiency', 'fluidHeight', 'eyeHeight', 'levitation'];
const booleanFields = ['onGround', 'sprinting', 'flying', 'passenger', 'swimming', 'gliding', 'slowFalling', 'dolphinsGrace',
  'climbing', 'scaffolding', 'shiftDown', 'jumping', 'powderSnowWalkable', 'fluidAbove', 'discardFriction', 'noGravity'];
/** @type {WeakMap<Plan,{input:Input,gravity:number,falling:boolean,drag:number,savedY:number}>} */ const plans = new WeakMap();

/** @param {number} angle */
export function minecraftSin(angle) { return sine[javaInt32(f(f(angle) * f(10430.378))) & 65535]; }
/** @param {number} angle */
export function minecraftCos(angle) { return sine[javaInt32(f(f(f(angle) * f(10430.378)) + 16384)) & 65535]; }
/** @param {unknown} input @returns {Vector} */
function vector(input) {
  const value = readDataRecord(input, ['x', 'y', 'z']);
  if (Object.values(value).some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new TypeError('动力学向量必须有限。');
  return Object.freeze(/** @type {import('../contracts/kernel.js').Position} */ (/** @type {unknown} */ (value)));
}
/** @param {Vector} value @param {Vector} change */
function add(value, change) { return { x: value.x + change.x, y: value.y + change.y, z: value.z + change.z }; }
/** @param {Vector} value @param {number} horizontal @param {number} vertical */
function scale(value, horizontal, vertical) { return { x: value.x * horizontal, y: value.y * vertical, z: value.z * horizontal }; }

/** KeyboardInput与LivingEntity之间的按键缩放，0.98只在此处应用一次。
 * @param {import('../contracts/kernel.js').ControlKeys} keys
 * @param {{movingSlowly:boolean,sneakingSpeed:number,usingItem:boolean,passenger:boolean}} options
 * @returns {Vector} */
export function playerMovementInput(keys, options) {
  const input = readDataRecord(keys, ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']);
  const state = readDataRecord(options, ['movingSlowly', 'sneakingSpeed', 'usingItem', 'passenger']);
  if (Object.values(input).some(value => typeof value !== 'boolean') ||
      ['movingSlowly', 'usingItem', 'passenger'].some(key => typeof state[key] !== 'boolean') ||
      typeof state.sneakingSpeed !== 'number' || !Number.isFinite(state.sneakingSpeed) || state.sneakingSpeed < 0 || state.sneakingSpeed > 1)
    throw new TypeError('按键缩放需要完整按键、移动状态和潜行速度。');
  let x = Number(input.left) - Number(input.right), z = Number(input.forward) - Number(input.back);
  if (state.movingSlowly) { x = f(x * f(state.sneakingSpeed)); z = f(z * f(state.sneakingSpeed)); }
  if (state.usingItem && !state.passenger) { x = f(x * f(0.2)); z = f(z * f(0.2)); }
  return Object.freeze({ x: f(x * f(0.98)), y: 0, z: f(z * f(0.98)) });
}

/** Entity.getInputVector的float三角函数和double归一化顺序。
 * @param {Vector} raw @param {number} speed @param {number} yaw @returns {Vector} */
export function relativePlayerInput(raw, speed, yaw) {
  let input = vector(raw);
  if (!Number.isFinite(speed) || !Number.isFinite(yaw)) throw new TypeError('动力学输入参数必须有限。');
  const lengthSquared = input.x * input.x + input.y * input.y + input.z * input.z;
  if (lengthSquared < 1e-7) return Object.freeze({ x: 0, y: 0, z: 0 });
  if (lengthSquared > 1) {
    const length = Math.sqrt(lengthSquared);
    input = { x: input.x / length, y: input.y / length, z: input.z / length };
  }
  input = scale(input, f(speed), f(speed));
  const angle = f(f(yaw) * f(0.017453292)), sin = minecraftSin(angle), cos = minecraftCos(angle);
  return Object.freeze({ x: input.x * cos - input.z * sin, y: input.y, z: input.z * cos + input.x * sin });
}

/** @param {Vector} raw @param {{strength:number,factor:number,boostAmplifier:number|null,sprinting:boolean,yaw:number}} options */
export function jumpPlayerVelocity(raw, { strength, factor, boostAmplifier, sprinting, yaw }) {
  const velocity = vector(raw);
  if (![strength, factor, yaw].every(Number.isFinite) || boostAmplifier !== null && (!Number.isInteger(boostAmplifier) || boostAmplifier < 0 || boostAmplifier > 255)) throw new TypeError('跳跃参数无效。');
  const boost = boostAmplifier === null ? 0 : f(f(0.1) * f(boostAmplifier + 1));
  const power = f(f(f(strength) * f(factor)) + boost);
  if (power <= f(1e-5)) return velocity;
  const angle = f(f(yaw) * f(0.017453292));
  return Object.freeze({ x: velocity.x - (sprinting ? minecraftSin(angle) * 0.2 : 0), y: power,
    z: velocity.z + (sprinting ? minecraftCos(angle) * 0.2 : 0) });
}

/** @param {number} yaw @param {number} pitch */
function look(yaw, pitch) {
  const y = f(-f(yaw) * f(0.017453292)), p = f(f(pitch) * f(0.017453292));
  return { x: f(minecraftSin(y) * minecraftCos(p)), y: -minecraftSin(p), z: f(minecraftCos(y) * minecraftCos(p)) };
}

/** @param {Vector} initial @param {Input} input @param {number} gravity */
function glide(initial, input, gravity) {
  const direction = look(input.yaw, input.pitch), pitch = f(f(input.pitch) * f(0.017453292));
  const horizontalLook = Math.sqrt(direction.x * direction.x + direction.z * direction.z);
  const horizontalSpeed = Math.sqrt(initial.x * initial.x + initial.z * initial.z);
  const length = Math.sqrt(direction.x * direction.x + direction.y * direction.y + direction.z * direction.z);
  const lift = Math.cos(pitch) ** 2 * Math.min(1, length / 0.4);
  let velocity = add(initial, { x: 0, y: gravity * (-1 + 0.75 * lift), z: 0 });
  if (velocity.y < 0 && horizontalLook > 0) {
    const force = velocity.y * -0.1 * lift;
    velocity = add(velocity, { x: direction.x * force / horizontalLook, y: force, z: direction.z * force / horizontalLook });
  }
  if (pitch < 0 && horizontalLook > 0) {
    const force = horizontalSpeed * -minecraftSin(pitch) * 0.04;
    velocity = add(velocity, { x: -direction.x * force / horizontalLook, y: force * 3.2, z: -direction.z * force / horizontalLook });
  }
  if (horizontalLook > 0) velocity = add(velocity, {
    x: (direction.x / horizontalLook * horizontalSpeed - velocity.x) * 0.1, y: 0,
    z: (direction.z / horizontalLook * horizontalSpeed - velocity.z) * 0.1
  });
  return scale(velocity, f(0.99), f(0.98));
}

/** 水中运动和涉水路线使用同一组加速度与阻尼，保留原版的 float 舍入顺序。
 * @param {Pick<Input,'sprinting'|'onGround'|'waterEfficiency'|'speed'|'dolphinsGrace'>} input */
export function waterTravelFactors(input){
  let drag = input.sprinting ? f(0.9) : f(0.8), acceleration = f(0.02);
  const efficiency = input.onGround ? f(input.waterEfficiency) : f(f(input.waterEfficiency) * f(0.5));
  if (efficiency > 0) {
    drag = f(drag + f(f(f(0.54600006) - drag) * efficiency));
    acceleration = f(acceleration + f(f(f(input.speed) - acceleration) * efficiency));
  }
  if (input.dolphinsGrace) drag = f(0.96);
  return {drag,acceleration};
}

/** LivingEntity与Player.travel的碰撞前阶段。碰撞和方块响应由世界移动端口执行。
 * @param {Input} raw @returns {Plan} */
export function preparePlayerTravel(raw) {
  const fields = readDataRecord(raw, inputFields);
  const input = /** @type {Input} */ (/** @type {unknown} */ (Object.freeze({ ...fields, velocity: vector(fields.velocity), input: vector(fields.input) })));
  if (booleanFields.some(key => typeof fields[key] !== 'boolean') || !['air', 'water', 'lava'].includes(input.medium) ||
      ['yaw', 'pitch', 'gravity', 'speed', 'flyingSpeed', 'blockFriction', 'waterEfficiency', 'fluidHeight', 'eyeHeight'].some(key => typeof fields[key] !== 'number' || !Number.isFinite(fields[key])) ||
      input.blockFriction <= 0 || input.waterEfficiency < 0 || input.waterEfficiency > 1 || input.fluidHeight < 0 || input.eyeHeight < 0 ||
      input.levitation !== null && (!Number.isInteger(input.levitation) || input.levitation < 0 || input.levitation > 255)) throw new TypeError('玩家动力学状态不完整或数值无效。');
  let velocity = input.velocity;
  const direction = look(input.yaw, input.pitch);
  if (input.swimming && !input.passenger && (direction.y <= 0 || input.jumping || input.fluidAbove)) {
    velocity = add(velocity, { x: 0, y: (direction.y - velocity.y) * (direction.y < -0.2 ? 0.085 : 0.06), z: 0 });
  }
  const falling = velocity.y <= 0;
  const gravity = input.noGravity ? 0 : input.slowFalling && falling ? Math.min(input.gravity, 0.01) : input.gravity;
  const savedY = velocity.y, flying = input.flying && !input.passenger;
  const phase = !input.flying && input.medium !== 'air' ? input.medium : input.gliding ? 'gliding' : 'air';
  let drag = f(0.91), acceleration;
  if (phase === 'water') {
    ({ drag, acceleration } = waterTravelFactors(input));
  } else if (phase === 'lava') acceleration = f(0.02);
  else if (phase === 'gliding') velocity = glide(velocity, input, gravity);
  else {
    drag = input.onGround ? f(f(input.blockFriction) * f(0.91)) : f(0.91);
    const friction = f(input.blockFriction);
    acceleration = input.onGround ? f(f(input.speed) * f(f(0.21600002) / f(f(friction * friction) * friction))) :
      flying ? f(f(input.flyingSpeed) * (input.sprinting ? 2 : 1)) : input.sprinting ? f(0.025999999) : f(0.02);
  }
  if (acceleration !== undefined) velocity = add(velocity, relativePlayerInput(input.input, acceleration, input.yaw));
  if (phase === 'air' && input.climbing) {
    velocity = { x: Math.max(-f(0.15), Math.min(f(0.15), velocity.x)), y: Math.max(-f(0.15), velocity.y), z: Math.max(-f(0.15), Math.min(f(0.15), velocity.z)) };
    if (velocity.y < 0 && input.shiftDown && !input.scaffolding) velocity = { ...velocity, y: 0 };
  }
  const plan = Object.freeze({ movement: Object.freeze(velocity), phase });
  plans.set(plan, { input, gravity, falling, drag, savedY });
  return plan;
}

/** @param {Vector} velocity @param {number} gravity @param {boolean} falling @param {boolean} sprinting */
function fluidGravity(velocity, gravity, falling, sprinting) {
  if (gravity === 0 || sprinting) return velocity;
  const y = falling && Math.abs(velocity.y - 0.005) >= 0.003 && Math.abs(velocity.y - gravity / 16) < 0.003 ? -0.003 : velocity.y - gravity / 16;
  return { ...velocity, y };
}

/** 碰撞后依原生顺序施加流体、重力与阻尼；同一计划只消费一次。
 * @param {Plan} plan @param {import('../contracts/player-dynamics.js').PlayerTravelCollision} collision @returns {Vector} */
export function finishPlayerTravel(plan, collision) {
  const state = plans.get(plan);
  if (!state) throw new TypeError('动力学计划未签发或已消费。');
  plans.delete(plan);
  const fields = readDataRecord(collision, ['velocity', 'horizontalCollision', 'canStepOut', 'previousY', 'climbing', 'powderSnowWalkable', 'chunkLoaded', 'positionY', 'minY']);
  if (['horizontalCollision', 'climbing', 'powderSnowWalkable', 'chunkLoaded'].some(key => typeof fields[key] !== 'boolean') ||
      ['previousY', 'positionY', 'minY'].some(key => typeof fields[key] !== 'number' || !Number.isFinite(fields[key])) ||
      typeof fields.canStepOut !== 'function') throw new TypeError('碰撞状态无效。');
  let velocity = vector(fields.velocity);
  const { input, gravity, falling, drag, savedY } = state;
  if (plan.phase === 'water') {
    if (fields.horizontalCollision && fields.climbing) velocity = { ...velocity, y: 0.2 };
    velocity = fluidGravity(scale(velocity, drag, f(0.8)), gravity, falling, input.sprinting);
  } else if (plan.phase === 'lava') {
    if (input.fluidHeight <= (input.eyeHeight < 0.4 ? 0 : 0.4)) velocity = fluidGravity(scale(velocity, 0.5, f(0.8)), gravity, falling, input.sprinting);
    else velocity = scale(velocity, 0.5, 0.5);
    if (gravity !== 0) velocity = { ...velocity, y: velocity.y - gravity / 4 };
  } else if (plan.phase === 'air') {
    if ((fields.horizontalCollision || input.jumping) && (fields.climbing || fields.powderSnowWalkable)) velocity = { ...velocity, y: 0.2 };
    const y = input.levitation !== null ? velocity.y + (0.05 * (input.levitation + 1) - velocity.y) * 0.2 :
      fields.chunkLoaded ? velocity.y - gravity : /** @type {number} */ (fields.positionY) > /** @type {number} */ (fields.minY) ? -0.1 : 0;
    velocity = { ...velocity, y };
    if (!input.discardFriction) velocity = scale(velocity, drag, f(0.98));
  }
  if ((plan.phase === 'water' || plan.phase === 'lava') && fields.horizontalCollision) {
    const free = fields.canStepOut({x: velocity.x, y: velocity.y + f(0.6) - /** @type {number} */ (fields.positionY) + /** @type {number} */ (fields.previousY), z: velocity.z});
    if (typeof free !== 'boolean') throw new TypeError('流体出口查询必须同步返回布尔结果。');
    if (free) velocity = { ...velocity, y: f(0.3) };
  }
  if (input.flying && !input.passenger) velocity = { ...velocity, y: savedY * 0.6 };
  return Object.freeze(velocity);
}
