import { types } from 'node:util';
import { PlayerStateError } from '../contracts/player-state.js';
import { playerRestSpeed } from '../contracts/player-physics.js';
import { restoringPassengerPose } from '../world/playerBody.js';
import { createPlayerCollisionStep } from './playerCollisionStep.js';
import { finishPlayerTravel, jumpPlayerVelocity, playerMovementInput, preparePlayerTravel } from './playerTravel.js';

/** @typedef {import('../contracts/kernel.js').Position} Vector */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Bounds */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/player-physics.js').PlayerPhysicsOwnerOptions} Options */
/** @typedef {import('../contracts/player-physics.js').PlayerPhysicsTickResult} TickResult */

const f = Math.fround;
const zeroKeys = Object.freeze({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
const poseDimensions = Object.freeze({
  0: Object.freeze({ width: f(0.6), height: f(1.8) }),
  1: Object.freeze({ width: f(0.6), height: f(0.6) }),
  3: Object.freeze({ width: f(0.6), height: f(0.6) }),
  4: Object.freeze({ width: f(0.6), height: f(0.6) }),
  5: Object.freeze({ width: f(0.6), height: f(1.5) })
});

/** @param {Readonly<Player['scope']>} a @param {Readonly<Player['scope']>} b */
function sameScope(a, b) {
  return a.sessionRef === b.sessionRef && a.epoch === b.epoch && a.configurationEpoch === b.configurationEpoch &&
    a.dimensionEpoch === b.dimensionEpoch && a.entityRevision === b.entityRevision;
}
/** @param {unknown} value */
function rejectAsync(value) {
  if (value && (typeof value === 'object' || typeof value === 'function') && typeof Reflect.get(value, 'then') === 'function') {
    void Promise.resolve(value).catch(() => {});
    return true;
  }
  return false;
}
/** @param {number|null|undefined} value */
function clampVelocityAxis(value) {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.abs(numeric) < playerRestSpeed ? 0 : numeric;
}
/** @param {Player} snap @param {string} key @param {number} fallback */
function attributeValue(snap, key, fallback) {
  const value = snap.attributes.attributes.find(entry => entry.key === key)?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
/** @param {Player} snap @param {string} id */
function effectAmplifier(snap, id) {
  const entry = snap.effects.effects.find(item => item.effect === id);
  return entry ? entry.amplifier : null;
}

/** 实体级客户端物理所有者：维护着地、跳跃冷却、支撑方块、摔落距离、姿态与疾跑，并在每次物理演进后签发移动样本。
 * @param {Options} options
 * @returns {import('../contracts/player-physics.js').PlayerPhysicsOwnerPort} */
export function createPlayerPhysicsOwner({ clock, player, world, blocks, movement, environment, entityCollisions, rules, readEquipment, controlInput, motionIssuer, validateControl, seat, vehicleDrive }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || !player || typeof player.snapshot !== 'function' ||
      typeof player.physicalPort?.update !== 'function' || typeof player.physicalPort?.prepareBody !== 'function' ||
      typeof player.physicalPort?.setPose !== 'function' || typeof player.physicalPort?.readMovementSpeed !== 'function' ||
      !world || typeof world.hasColumn !== 'function' || typeof world.readDimensionProperties !== 'function' || typeof world.readDimension !== 'function' ||
      !blocks || typeof blocks.query !== 'function' || !movement || typeof movement.query !== 'function' ||
      !environment || typeof environment.query !== 'function' || typeof environment.queryLiquid !== 'function' || typeof environment.querySupport !== 'function' ||
      !entityCollisions || typeof entityCollisions.query !== 'function' || typeof readEquipment !== 'function' ||
      !controlInput || typeof controlInput.read !== 'function' || !motionIssuer || typeof motionIssuer.observe !== 'function' ||
      typeof motionIssuer.capture !== 'function' || typeof motionIssuer.captureControls !== 'function' || typeof validateControl !== 'function') {
    throw new TypeError('物理所有者需要完整的玩家、世界、碰撞、环境、控制与样本端口。');
  }

  let disposed = false;
  let busy = false;
  /** @type {Player['scope']|null} */ let boundScope = null;
  /** @type {Player['position']['lastCorrection']} */ let lastCorrection = null;
  let noJumpDelay = 0;
  /** @type {Vector|null} */ let supportingBlockPos = null;
  let fallDistance = 0;
  let sprinting = false;
  let horizontalCollision = false;
  let swimming = false;

  /** @param {import('../contracts/kernel.js').WorldReadContext} context */
  function controlValid(context) {
    const raw = /** @type {unknown} */ (validateControl(context));
    if (rejectAsync(raw)) return false;
    return raw === true;
  }

  /** @param {string|null} reason @param {number|null} [pose] @returns {TickResult} */
  function skipped(reason, pose = null) {
    return Object.freeze({ status: /** @type {const} */ ('skipped'), reason, inputFrame: null, step: null, motionToken: null, jumped: false, sprinting, sneaking: false, pose });
  }
  /** @returns {Player|null} */
  function readPlayer() {
    try { return player.snapshot(); }
    catch (error) {
      if (error instanceof PlayerStateError && ['stalePlayerEntity', 'stalePlayerBody'].includes(error.code)) return null;
      throw error;
    }
  }
  /** @returns {boolean|null} */
  function readLeatherBoots() {
    const raw = /** @type {unknown} */ (readEquipment());
    if (rejectAsync(raw)) return null;
    if (!raw || typeof raw !== 'object' || types.isProxy(raw)) return null;
    const eq = /** @type {import('../contracts/player-inventory.js').EquipmentSnapshot} */ (raw);
    const feet = eq.slots?.feet?.item;
    if (!feet) return null;
    if (feet.kind === 'empty') return false;
    if (feet.kind === 'resolved' && feet.value && typeof feet.value === 'object') {
      const id = Reflect.get(feet.value, 'id');
      if (typeof id === 'string') return id === 'minecraft:leather_boots';
    }
    return null;
  }

  /** @param {Vector} pos @param {number} scale @param {number} candidatePose @param {import('../contracts/physics-context.js').PhysicsReadContext} context @param {import('../contracts/block-rules.js').BlockCollisionContext|null} collisionContext */
  function canFitPose(pos, scale, candidatePose, context, collisionContext) {
    const base = /** @type {Record<number,{width:number,height:number}>} */ (poseDimensions)[candidatePose] ?? poseDimensions[0];
    const halfWidth = f(base.width * scale) / 2;
    const height = f(base.height * scale);
    if (halfWidth <= 1e-6 || height <= 1e-6) return true;
    const box = Object.freeze({
      minX: pos.x - halfWidth + 1e-7, minY: pos.y + 1e-7, minZ: pos.z - halfWidth + 1e-7,
      maxX: pos.x + halfWidth - 1e-7, maxY: pos.y + height - 1e-7, maxZ: pos.z + halfWidth - 1e-7
    });
    if (box.minX >= box.maxX || box.minY >= box.maxY || box.minZ >= box.maxZ) return true;
    const blockResult = blocks.query(box, context, collisionContext);
    if (blockResult.status === 'unknown') return null;
    if (blockResult.status === 'blocked' || blockResult.boxes.length > 0) return false;
    const entityResult = entityCollisions.query(box, context);
    if (entityResult.shapes === null) return null;
    return entityResult.shapes.length === 0;
  }

  /** @param {Bounds} bounds @param {import('../contracts/kernel.js').WorldReadContext} context @param {import('../contracts/block-rules.js').BlockCollisionContext|null} collisionContext */
  function isFreeBox(bounds, context, collisionContext) {
    const blockResult = blocks.query(bounds, context, collisionContext);
    if (blockResult.status !== 'clear' || blockResult.boxes.length > 0) return false;
    const entityResult = entityCollisions.query(bounds, context);
    return entityResult.shapes !== null && entityResult.shapes.length === 0;
  }

  /** @param {Bounds} bounds @param {number} dx @param {number} dy @param {number} dz @returns {Bounds} */
  function offsetBounds(bounds, dx, dy, dz) {
    return Object.freeze({
      minX: bounds.minX + dx, minY: bounds.minY + dy, minZ: bounds.minZ + dz,
      maxX: bounds.maxX + dx, maxY: bounds.maxY + dy, maxZ: bounds.maxZ + dz
    });
  }

  /** @param {Bounds} bounds @param {number} stepHeight @param {number} mx @param {number} mz @param {import('../contracts/kernel.js').WorldReadContext} context @param {import('../contracts/block-rules.js').BlockCollisionContext|null} collisionContext */
  function backOffFromEdge(bounds, stepHeight, mx, mz, context, collisionContext) {
    let x = mx, z = mz;
    const drop = Math.max(0, stepHeight);
    const step = 0.05;
    let budget = 256;
    /** @param {number} dx @param {number} dz */
    const shrink = (dx, dz) => {
      const slab = Object.freeze({
        minX: bounds.minX + dx, minY: bounds.minY - drop - 1e-5, minZ: bounds.minZ + dz,
        maxX: bounds.maxX + dx, maxY: bounds.minY, maxZ: bounds.maxZ + dz
      });
      const blockResult = blocks.query(slab, context, collisionContext);
      const entityResult = entityCollisions.query(slab, context);
      const hasSupport = blockResult.status === 'blocked' || blockResult.boxes.length > 0 ||
        (entityResult.shapes !== null && entityResult.shapes.length > 0);
      return !hasSupport;
    };
    while (x !== 0 && budget-- > 0 && shrink(x, 0)) {
      x = Math.abs(x) <= step ? 0 : x > 0 ? x - step : x + step;
    }
    while (z !== 0 && budget-- > 0 && shrink(0, z)) {
      z = Math.abs(z) <= step ? 0 : z > 0 ? z - step : z + step;
    }
    while (x !== 0 && z !== 0 && budget-- > 0 && shrink(x, z)) {
      x = Math.abs(x) <= step ? 0 : x > 0 ? x - step : x + step;
      z = Math.abs(z) <= step ? 0 : z > 0 ? z - step : z + step;
    }
    return { x, z };
  }

  /** @type {ReturnType<typeof createPlayerCollisionStep>|null} */ let stepper = null;
  /** @type {((player:Player,context:import('../contracts/kernel.js').WorldReadContext,state:import('../contracts/player-collision-step.js').PhysicalStepState)=>import('../contracts/player-collision-step.js').PhysicalProposal)|null} */
  let activeDynamics = null;
  /** @type {((player:Player,context:import('../contracts/kernel.js').WorldReadContext,velocity:Vector,result:import('../contracts/world-movement.js').WorldMovementResult)=>Vector)|null} */
  let activeFinish = null;

  /** @type {number|undefined} */ let scheduledStepMonoMs;
  /** @type {(()=>boolean)|null} */ let stepInputCurrent = null;
  stepper = createPlayerCollisionStep({
    clock, player, movement, readSchedule: () => scheduledStepMonoMs,
    validateControl: context => controlValid(context) && stepInputCurrent?.() === true,
    readDynamics: (state, context, stepState) => {
      if (!activeDynamics) throw new Error('物理动态方案未绑定当前帧。');
      return activeDynamics(state, context, stepState);
    },
    finishDynamics: (state, context, velocity, moveResult) => {
      if (!activeFinish) throw new Error('物理收尾方案未绑定当前帧。');
      return activeFinish(state, context, velocity, moveResult);
    }
  });

  /** @param {import('../contracts/physics-context.js').PhysicsReadContext} context @param {number} [scheduledMonoMs] @returns {TickResult} */
  function tick(context, scheduledMonoMs) {
    if (busy) throw new Error('玩家物理所有者不能重入。');
    if (disposed || !stepper) return skipped('disposed');
    busy = true;
    try {
      if (scheduledMonoMs !== undefined) {
        const now = clock.nowMonoMs();
        if (!Number.isFinite(scheduledMonoMs) || scheduledMonoMs < 0 || scheduledMonoMs > now || now >= scheduledMonoMs + 50) return skipped('stale');
      }
      scheduledStepMonoMs = scheduledMonoMs;
      const lastSent = motionIssuer.observe(context);
      if (!lastSent) return skipped('unobserved');
      let snap = readPlayer();
      if (!snap || !snap.coverage.player || !snap.position.replyCompleted || !snap.body.boundingBox) return skipped('positionUnavailable');

      const scopeChanged = !boundScope || !sameScope(boundScope, snap.scope);
      const correctionChanged = !scopeChanged && lastCorrection !== snap.position.lastCorrection;
      if (scopeChanged) {
        boundScope = snap.scope; lastCorrection = snap.position.lastCorrection;
        noJumpDelay = 0; supportingBlockPos = null; fallDistance = 0;
        sprinting = false; horizontalCollision = false; swimming = false;
      } else if (correctionChanged) {
        lastCorrection = snap.position.lastCorrection;
        noJumpDelay = 0; supportingBlockPos = null; fallDistance = 0;
        horizontalCollision = false;
      }

      const frame = controlInput.read();
      const inputCurrent = () => controlInput.read() === frame;
      stepInputCurrent = inputCurrent;
      const keys = frame?.keys ?? zeroKeys;
      const nextJumpDelayBase = noJumpDelay > 0 ? noJumpDelay - 1 : 0;

      player.physicalPort.prepareBody();
      snap = readPlayer();
      if (!snap || !snap.body.boundingBox) return skipped('positionUnavailable');

      const pos = snap.position.position;
      if ([pos.x, pos.y, pos.z, pos.yaw, pos.pitch].some(v => typeof v !== 'number' || !Number.isFinite(v))) {
        return skipped('positionUnavailable');
      }
      const originPos = Object.freeze({ x: /** @type {number} */ (pos.x), y: /** @type {number} */ (pos.y), z: /** @type {number} */ (pos.z) });
      // 未写出的旧角度不随下一帧惯性重发，也不再用来决定前进方向。
      const targetYaw = f(frame?.view?.yaw ?? lastSent.yaw), targetPitch = f(frame?.view?.pitch ?? lastSent.pitch);
      const view = targetYaw === pos.yaw && targetPitch === pos.pitch ? null : Object.freeze({ yaw: targetYaw, pitch: targetPitch });

      const riding=seat?seat(context):null;
      if(riding!==null){
        // 乘客不能用地面重力推进脚位，也不能把矿车位移作为玩家位置包发回。
        supportingBlockPos=null;fallDistance=0;horizontalCollision=false;swimming=false;sprinting=false;
        if(!inputCurrent()||!controlValid(context))return skipped('controlUnavailable',snap.body.pose);
        const seatedPose=riding&&restoringPassengerPose(snap)?0:snap.body.pose;
        if(seatedPose!==snap.body.pose)player.physicalPort.setPose(seatedPose);
        const currentPosition=riding??originPos;
        if(view||riding||snap.position.velocity.y!==0)
          player.physicalPort.update({position:{...pos,...currentPosition,...view},velocity:{x:0,y:0,z:0}});
        const drive=vehicleDrive?.(frame);
        if(drive){
          if(!riding||lastSent.sprinting||lastSent.sneaking||!controlValid(context)||!inputCurrent()||!drive.current())
            return skipped('controlUnavailable',seatedPose);
          const current=()=>inputCurrent()&&drive.current();
          const motionToken=drive.kind==='boat'?motionIssuer.captureBoat(context,drive.step,current,frame?.validUntilMonoMs):
            motionIssuer.captureHorse(context,drive.step,current,frame?.validUntilMonoMs);
          return Object.freeze({status:'driving',reason:null,inputFrame:frame,step:null,motionToken,
            jumped:false,sprinting:false,sneaking:false,pose:seatedPose});
        }
        const release={sprinting:lastSent.sprinting,sneaking:lastSent.sneaking};
        if(!frame?.view&&!release.sprinting&&!release.sneaking)return skipped('riding',seatedPose);
        const motionToken=motionIssuer.captureControls(context,release,inputCurrent);
        return Object.freeze({status:'oriented',reason:null,inputFrame:frame,step:null,motionToken,
          jumped:false,sprinting:false,sneaking:false,pose:seatedPose});
      }
      const flying = snap.abilities.client.flying;
      const scale = snap.body.scale ?? 1;
      const sleeping = snap.body.lastPoseInput?.pose === 2 && snap.position.lastSleepingMove !== null;
      const desiredPose = sleeping ? 2 : snap.metadataFlags.shared.fallFlying ? 1 : swimming ? 3 : keys.sneak && !flying ? 5 : 0;
      let targetPose = desiredPose;
      if (desiredPose !== 2 && snap.abilities.gamemode !== 3) {
        const candidates = desiredPose === 0 ? [0, 5, 3] : desiredPose === 5 ? [5, 3] : [desiredPose, 5, 3];
        const poseContext = { entityBottom: snap.body.boundingBox.minY, descending: keys.sneak, fallDistance, canWalkOnPowderSnow: false, canStandOnWater: false, canStandOnLava: false };
        for (const candidate of candidates) {
          const fits = canFitPose(originPos, scale, candidate, context, poseContext);
          if (fits === true) { targetPose = candidate; break; }
          if (fits === null) { targetPose = desiredPose; break; }
          if (candidate === candidates[candidates.length - 1]) targetPose = candidate;
        }
      }
      const priorPose = snap.body.pose;
      player.physicalPort.setPose(targetPose);
      snap = readPlayer();
      if (!snap || !snap.body.boundingBox) return skipped('positionUnavailable');

      const dimPropsRaw = world.readDimensionProperties(context);
      if (rejectAsync(dimPropsRaw) || !dimPropsRaw || !dimPropsRaw.value) {
        return skipped(dimPropsRaw?.reason === 'stale' ? 'stale' : 'worldUnknown', snap.body.pose);
      }
      const ultrawarm = dimPropsRaw.value.ultrawarm;
      const leatherBoots = readLeatherBoots();

      const preEnv = environment.query(snap, context, {
        fallDistance, descending: keys.sneak, leatherBoots, ultrawarm,
        supportingBlockPos, applyFluidPush: true, isCurrent: () => !disposed && controlValid(context)
      });
      if (preEnv.status !== 'calculated' || !preEnv.value) {
        if (preEnv.reason !== 'unloaded') return skipped(preEnv.reason ?? 'worldUnknown', snap.body.pose);
        const current = readPlayer();
        if (!current || !sameScope(current.scope, snap.scope) || current.position.revision !== snap.position.revision ||
            current.body.revision !== snap.body.revision) return skipped('positionChanged');
        // 按目标姿态查询地形失败，保留此前的实际身体尺寸。
        if (current.body.pose !== priorPose) player.physicalPort.setPose(priorPose);
        const release = { sprinting: lastSent.sprinting && (!keys.forward || keys.back), sneaking: lastSent.sneaking && !keys.sneak };
        if (!frame?.view && !view && !release.sprinting && !release.sneaking) return skipped('unloaded', priorPose);
        if (!inputCurrent() || !controlValid(context)) return skipped('controlUnavailable', priorPose);
        if (view) player.physicalPort.update({ position: { ...current.position.position, ...view }, velocity: current.position.velocity });
        if (!frame?.view && !release.sprinting && !release.sneaking) return skipped('unloaded', priorPose);
        if (release.sprinting) sprinting = false;
        const motionToken = motionIssuer.captureControls(context, release, inputCurrent);
        if (!frame?.view) return Object.freeze({ ...skipped('unloaded', priorPose), motionToken });
        return Object.freeze({ status: 'oriented', reason: null, inputFrame: frame, step: null, motionToken,
          jumped: false, sprinting: lastSent.sprinting && !release.sprinting, sneaking: lastSent.sneaking && !release.sneaking, pose: priorPose });
      }
      const envBefore = preEnv.value;

      const clampedVel = {
        x: clampVelocityAxis(envBefore.velocity.x),
        y: clampVelocityAxis(envBefore.velocity.y),
        z: clampVelocityAxis(envBefore.velocity.z)
      };

      const usingItem = snap.metadataFlags.living.clientUsingItem ?? snap.metadataFlags.living.usingItemRequested;
      const blindness = effectAmplifier(snap, 'minecraft:blindness') !== null;
      const movingSlowly = targetPose === 5 || keys.sneak && !flying;
      const canSprintInWater = envBefore.medium === 'water';
      const hasForward = keys.forward && !keys.back;
      const sprintForbidden = !hasForward || usingItem || blindness || envBefore.medium === 'lava' ||
        (snap.vitals.client.food <= 6 && !snap.abilities.client.mayfly) || horizontalCollision ||
        (keys.sneak && !canSprintInWater) || (movingSlowly && !canSprintInWater);
      const nextSprinting = !sprintForbidden && (keys.sprint || sprinting && lastSent.sprinting);
      const nextSwimming = envBefore.medium === 'water' && (nextSprinting && envBefore.water.depth >= 0.4 || swimming && envBefore.water.touching);
      const speed = player.physicalPort.readMovementSpeed(nextSprinting);

      let tickJumped = false;
      let nextJumpDelay = nextJumpDelayBase;
      /** @type {ReturnType<typeof preparePlayerTravel>|null} */ let travelPlan = null;
      /** @type {Vector} */ let proposedMovement = { x: 0, y: 0, z: 0 };
      let stuckActive = false;
      let prevOnGroundState = false;
      let nextFallDistance = fallDistance;
      /** @type {Vector|null} */ let nextSupport = supportingBlockPos;
      let nextHorizontalCollision = horizontalCollision;

      activeDynamics = (prepared, _ctx, stepState) => {
        prevOnGroundState = stepState.onGround === true;
        let vel = { ...clampedVel };
        const sneakingSpeed = attributeValue(prepared, 'player.sneaking_speed', 0.3);
        const moveInput = playerMovementInput(keys, { movingSlowly, sneakingSpeed, usingItem, passenger: false });

        if (flying) {
          const flySpeed = prepared.abilities.client.flyingSpeed;
          if (keys.sneak) vel = { ...vel, y: vel.y - flySpeed * 3 };
          if (keys.jump) vel = { ...vel, y: vel.y + flySpeed * 3 };
        } else if (keys.jump) {
          const swimThreshold = prepared.body.dimensions.eyeHeight < 0.4 ? 0 : 0.4;
          const inFluid = envBefore.medium === 'water' || envBefore.medium === 'lava';
          if (inFluid && (!prevOnGroundState || envBefore.fluidHeight > swimThreshold)) {
            vel = { ...vel, y: vel.y + f(0.04) };
          } else if ((prevOnGroundState || envBefore.inPowderSnow && envBefore.powderSnowWalkable) && nextJumpDelay === 0) {
            const strength = attributeValue(prepared, 'generic.jump_strength', 0.41999998688697815);
            const boost = effectAmplifier(prepared, 'minecraft:jump_boost');
            vel = jumpPlayerVelocity(vel, { strength, factor: envBefore.jumpFactor, boostAmplifier: boost, sprinting: nextSprinting, yaw: targetYaw });
            nextJumpDelay = 10;
            tickJumped = true;
          }
        }

        const gravity = attributeValue(prepared, 'generic.gravity', 0.08);
        const waterEfficiency = attributeValue(prepared, 'generic.water_movement_efficiency', 0);
        const plan = preparePlayerTravel({
          velocity: vel, input: moveInput, yaw: targetYaw, pitch: targetPitch,
          medium: envBefore.medium, onGround: prevOnGroundState,
          sprinting: nextSprinting, flying, passenger: false, swimming: nextSwimming,
          gliding: prepared.metadataFlags.shared.fallFlying,
          slowFalling: effectAmplifier(prepared, 'minecraft:slow_falling') !== null,
          dolphinsGrace: effectAmplifier(prepared, 'minecraft:dolphins_grace') !== null,
          climbing: envBefore.climbing, scaffolding: envBefore.scaffolding,
          shiftDown: keys.sneak, jumping: keys.jump, powderSnowWalkable: envBefore.powderSnowWalkable,
          fluidAbove: envBefore.fluidAbove, discardFriction: false, noGravity: false,
          gravity, speed, flyingSpeed: prepared.abilities.client.flyingSpeed,
          blockFriction: envBefore.friction, waterEfficiency, fluidHeight: envBefore.fluidHeight,
          eyeHeight: prepared.body.dimensions.eyeHeight,
          levitation: effectAmplifier(prepared, 'minecraft:levitation')
        });
        travelPlan = plan;

        let mx = plan.movement.x, my = plan.movement.y, mz = plan.movement.z;
        let stuckX = 1, stuckY = 1, stuckZ = 1;
        for (const pending of envBefore.pendingResponses) {
          if (pending.kind === 'cobweb') { stuckX = Math.min(stuckX, 0.25); stuckY = Math.min(stuckY, 0.05); stuckZ = Math.min(stuckZ, 0.25); stuckActive = true; }
          else if (pending.kind === 'sweetBerryBush') { stuckX = Math.min(stuckX, 0.8); stuckY = Math.min(stuckY, 0.75); stuckZ = Math.min(stuckZ, 0.8); stuckActive = true; }
          else if (pending.kind === 'powderSnow') { stuckX = Math.min(stuckX, 0.9); stuckY = Math.min(stuckY, 1.5); stuckZ = Math.min(stuckZ, 0.9); stuckActive = true; }
        }
        if (stuckActive) { mx *= stuckX; my *= stuckY; mz *= stuckZ; }

        if (prevOnGroundState && keys.sneak && !flying && (mx !== 0 || mz !== 0) && prepared.body.boundingBox) {
          const stepHeight = attributeValue(prepared, 'generic.step_height', 0.6);
          const backed = backOffFromEdge(prepared.body.boundingBox, stepHeight, mx, mz, context, envBefore.collisionContext);
          mx = backed.x; mz = backed.z;
        }
        proposedMovement = Object.freeze({ x: mx, y: my, z: mz });
        return view ? Object.freeze({ movement: proposedMovement, nextVelocity: proposedMovement, view }) :
          Object.freeze({ movement: proposedMovement, nextVelocity: proposedMovement });
      };

      let finishUnknownReason = null;
      const envUnknownMarker = Object.freeze({});
      activeFinish = (prepared, ctx, clipped, moveResult) => {
        if (!travelPlan || !moveResult.bounds) throw new Error('物理碰撞后缺乏有效动力学计划。');
        const newBounds = moveResult.bounds;
        const newPos = Object.freeze({
          x: /** @type {number} */ (prepared.position.position.x) + (moveResult.movement?.x ?? 0),
          y: /** @type {number} */ (prepared.position.position.y) + (moveResult.movement?.y ?? 0),
          z: /** @type {number} */ (prepared.position.position.z) + (moveResult.movement?.z ?? 0)
        });
        const nextOnGround = moveResult.onGround === true || (moveResult.stepped && prevOnGroundState) ? true : proposedMovement.y !== 0 ? false : prevOnGroundState;
        nextHorizontalCollision = moveResult.horizontalCollision === true;

        if (!nextOnGround) nextSupport = null;
        else {
          const supportBox = Object.freeze({ minX: newBounds.minX, minY: newBounds.minY - 1e-6, minZ: newBounds.minZ, maxX: newBounds.maxX, maxY: newBounds.minY, maxZ: newBounds.maxZ });
          const supportRes = environment.querySupport({
            position: newPos, bounds: supportBox,
            collisionContext: Object.freeze({ ...envBefore.collisionContext, entityBottom: newBounds.minY })
          }, context);
          nextSupport = supportRes.status === 'calculated' ? supportRes.value : null;
        }

        let vel = stuckActive ? { x: 0, y: 0, z: 0 } : { ...clipped };
        const postEnv = environment.query(prepared, context, {
          fallDistance, descending: keys.sneak, leatherBoots, ultrawarm,
          supportingBlockPos: nextSupport, applyFluidPush: false,
          position: newPos, bounds: newBounds, velocity: vel,
          isCurrent: () => !disposed && controlValid(ctx)
        });
        if (postEnv.status !== 'calculated' || !postEnv.value) {
          finishUnknownReason = postEnv.reason ?? 'worldUnknown';
          throw envUnknownMarker;
        }
        const after = postEnv.value;

        let bounced = false;
        if (moveResult.verticalCollision && proposedMovement.y < 0 && !keys.sneak) {
          if (after.pendingResponses.some(item => item.kind === 'slime')) {
            vel = { ...vel, y: -proposedMovement.y }; bounced = true;
          } else if (after.pendingResponses.some(item => item.kind === 'bed')) {
            vel = { ...vel, y: -proposedMovement.y * 0.66 }; bounced = true;
          }
        }

        if (stuckActive || after.climbing || flying || after.medium === 'water' || (nextOnGround && !bounced)) nextFallDistance = 0;
        else if (nextOnGround && bounced) nextFallDistance = 0;
        else if (after.medium === 'lava') nextFallDistance = fallDistance * 0.5;
        else if ((moveResult.movement?.y ?? 0) < 0) nextFallDistance = fallDistance - /** @type {number} */ (moveResult.movement?.y ?? 0);

        vel = { x: vel.x * after.speedFactor, y: vel.y, z: vel.z * after.speedFactor };

        const dim = world.readDimension(ctx);
        const minY = dim.value?.minY ?? -64;
        const colX = Math.floor(newPos.x / 16), colZ = Math.floor(newPos.z / 16);
        const loaded = world.hasColumn(colX, colZ, ctx) === true;

        vel = finishPlayerTravel(travelPlan, {
          velocity: vel,
          horizontalCollision: nextHorizontalCollision,
          previousY: /** @type {number} */ (prepared.position.position.y),
          canStepOut: offset => {
            const box = offsetBounds(newBounds, offset.x, offset.y, offset.z);
            if (!isFreeBox(box, ctx, after.collisionContext)) return false;
            const liq = environment.queryLiquid(box, ctx);
            return liq.status === 'calculated' && liq.value === false;
          },
          climbing: after.climbing,
          powderSnowWalkable: after.powderSnowWalkable,
          chunkLoaded: loaded,
          positionY: newPos.y,
          minY
        });

        for (const pending of after.pendingResponses) {
          if (pending.kind === 'honey') {
            if (nextHorizontalCollision && vel.y < -0.05) vel = { ...vel, y: -0.05 };
            nextFallDistance = 0;
          } else if (pending.kind === 'bubbleColumn' && rules) {
            const drag = rules.stateById(pending.stateId)?.properties?.drag;
            if (drag === 'true') vel = { ...vel, y: Math.max(-0.3, vel.y - 0.03) };
            else if (drag === 'false') {
              const airAbove = after.currentBlock.name !== after.movementBlock.name || after.aboveFluid === null;
              vel = { ...vel, y: airAbove ? Math.min(0.7, vel.y + 0.06) : Math.min(1.8, vel.y + 0.1) };
            }
          }
        }
        return Object.freeze(vel);
      };

      /** @type {import('../contracts/player-collision-step.js').PhysicalStepResult} */ let stepResult;
      try {
        stepResult = stepper.step(context, envBefore.collisionContext);
      } catch (error) {
        if (error === envUnknownMarker) return skipped(finishUnknownReason ?? 'worldUnknown', snap.body.pose);
        throw error;
      } finally {
        activeDynamics = null;
        activeFinish = null;
      }

      if (stepResult.status !== 'applied') return skipped(stepResult.reason, snap.body.pose);

      noJumpDelay = nextJumpDelay;
      supportingBlockPos = nextSupport;
      fallDistance = nextFallDistance;
      sprinting = nextSprinting;
      horizontalCollision = nextHorizontalCollision;
      swimming = nextSwimming;

      const motionToken = motionIssuer.capture(context, stepResult.onGround, { sprinting, sneaking: keys.sneak }, inputCurrent);
      const latest = readPlayer();
      return Object.freeze({
        status: /** @type {const} */ ('stepped'),
        reason: null,
        inputFrame: frame,
        step: stepResult,
        motionToken,
        jumped: tickJumped,
        sprinting,
        sneaking: keys.sneak,
        pose: latest?.body.pose ?? targetPose
      });
    } finally { scheduledStepMonoMs = undefined; stepInputCurrent = null; busy = false; }
  }

  function dispose() {
    if (disposed) return false;
    disposed = true;
    stepper?.dispose();
    stepper = null;
    boundScope = null;
    lastCorrection = null;
    supportingBlockPos = null;
    activeDynamics = null;
    activeFinish = null;
    return true;
  }

  return Object.freeze({
    tick,
    dispose,
    inspect: () => Object.freeze({ fallDistance, noJumpDelay, sprinting, swimming, horizontalCollision, supportingBlockPos, disposed })
  });
}
