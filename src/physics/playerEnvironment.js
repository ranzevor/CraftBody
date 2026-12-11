import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';

/** @typedef {import('../contracts/player-environment.js').Vector} Vector */
/** @typedef {import('../contracts/player-environment.js').Bounds} Bounds */
/** @typedef {import('../contracts/player-environment.js').ReadContext} Context */
/** @typedef {import('../contracts/player-environment.js').PlayerEnvironmentReason} Reason */
/** @typedef {import('../contracts/player-environment.js').PendingBlockResponse} PendingResponse */
const f = Math.fround;
const epsilon = 1e-7;
const bindingFields = Object.freeze(['sessionRef', 'epoch', 'configurationEpoch', 'dimensionEpoch', 'worldRevision']);

/** @param {unknown} raw @param {boolean} [integer] @returns {Vector} */
function vector(raw, integer = false) {
  const value = readDataRecord(raw, ['x', 'y', 'z']);
  if (Object.values(value).some(number => typeof number !== 'number' || !Number.isFinite(number) || integer && !Number.isSafeInteger(number))) {
    throw new TypeError('物理环境坐标必须是有限数据，格坐标必须为整数。');
  }
  return Object.freeze(/** @type {Vector} */ (/** @type {unknown} */ (value)));
}

/** @param {unknown} raw @returns {Bounds} */
function bounds(raw) {
  const value = readDataRecord(raw, ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ']);
  if (Object.values(value).some(number => typeof number !== 'number' || !Number.isFinite(number))) throw new TypeError('物理环境需要有限且有正体积的身体范围。');
  const box = /** @type {Bounds} */ (/** @type {unknown} */ (value));
  if (box.minX >= box.maxX || box.minY >= box.maxY || box.minZ >= box.maxZ) throw new TypeError('物理环境需要有限且有正体积的身体范围。');
  return Object.freeze(box);
}

/** @param {()=>boolean} callback */
function synchronous(callback) {
  const value = /** @type {unknown} */ (callback());
  if (types.isPromise(value)) { void value.catch(() => {}); return false; }
  return value === true;
}

/** @param {Bounds} box @param {Vector} offset @returns {Bounds} */
function translated(box, offset) {
  return Object.freeze({ minX: box.minX + offset.x, minY: box.minY + offset.y, minZ: box.minZ + offset.z,
    maxX: box.maxX + offset.x, maxY: box.maxY + offset.y, maxZ: box.maxZ + offset.z });
}

/** @param {Vector} position */
function blockPosition(position) { return Object.freeze({ x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) }); }

/** @param {Vector} a @param {Vector} b */
function comparePositions(a, b) { return a.y - b.y || a.z - b.z || a.x - b.x; }

/** 读取当前实体的环境事实；不发布位置、修改控制或发送游戏动作。
 * @param {import('../contracts/player-environment.js').PlayerEnvironmentOptions} options
 * @returns {import('../contracts/player-environment.js').PlayerEnvironmentPort} */
export function createPlayerEnvironment({ world, physics, rules, clock, validateRead, maxCells = 65536 }) {
  if (!world || typeof world.readDimension !== 'function' || typeof world.readBlock !== 'function' || typeof world.readTag !== 'function' ||
      typeof world.readFluidContact !== 'function' || physics?.gameVersion !== '1.21.1' || rules?.gameVersion !== '1.21.1' ||
      physics.protocolVersion !== 767 || rules.protocolVersion !== 767 || typeof clock?.nowMonoMs !== 'function' || typeof validateRead !== 'function') {
    throw new TypeError('玩家环境需要当前世界、标签、流体、固定运动数据与读取资格。');
  }
  if (!Number.isSafeInteger(maxCells) || maxCells < 1 || maxCells > 65536) throw new RangeError('玩家环境格子预算必须在1至65536之间。');

  /** @param {Context} context @param {()=>boolean} [qualification] */
  function reader(context, qualification = () => true) {
    const marker = Object.freeze({});
    /** @type {Reason|null} */ let reason = null;
    /** @type {string|null} */ let detail = null;
    /** @type {import('../contracts/world-state.js').WorldBinding|null} */ let binding = null;
    /** @type {number|null} */ let revision = null;
    /** @type {import('../contracts/world-state.js').WorldDimension|null} */ let dimension = null;
    /** @type {Map<string,Readonly<{position:Vector,stateId:number,rule:import('../contracts/block-rules.js').BlockStateRule,motion:import('../contracts/block-motion.js').BlockMotionRule}>>} */ const cells = new Map();
    /** @type {Map<string,import('../contracts/server-tags.js').TagMembership>} */ const tags = new Map();
    /** @type {(()=>boolean)[]} */ const sources = [];
    /** @param {Reason} failure @param {string|null} [object] @returns {never} */
    function fail(failure, object = null) { reason = failure; detail = object; throw marker; }
    function live() {
      const sampled = clock.nowMonoMs();
      return context?.clock === clock && context.signal instanceof AbortSignal && !context.signal.aborted && Number.isFinite(sampled) &&
        sampled < context.deadlineMonoMs && synchronous(() => validateRead(context)) && synchronous(qualification) && !context.signal.aborted && clock.nowMonoMs() < context.deadlineMonoMs;
    }
    function current() {
      if (!binding || revision === null || !live()) return false;
      for (const source of sources) if (!synchronous(source) || !live()) return false;
      const state = world.readDimension(context);
      if (!state.value || state.stateRevision !== revision || !state.coverage || context.signal.aborted || clock.nowMonoMs() >= context.deadlineMonoMs) return false;
      const coverage = readDataRecord(state.coverage, ['dimensionRef', 'binding']);
      const selected = readDataRecord(coverage.binding, [...bindingFields]);
      return bindingFields.every(key => selected[key] === Reflect.get(/** @type {object} */ (binding), key)) &&
        sources.every(source => synchronous(source)) && live();
    }
    function start() {
      if (!live()) fail('stale');
      const state = world.readDimension(context);
      if (!state.value) fail(state.reason === 'stale' ? 'stale' : 'uninitialized');
      const coverage = readDataRecord(state.coverage, ['dimensionRef', 'binding']);
      const selected = readDataRecord(coverage.binding, [...bindingFields]);
      binding = Object.freeze(/** @type {import('../contracts/world-state.js').WorldBinding} */ (/** @type {unknown} */ (selected)));
      revision = state.stateRevision;
      dimension = state.value;
      if (binding.sessionRef !== context.sessionRef || binding.epoch !== context.epoch || binding.dimensionEpoch !== context.dimensionEpoch || !current()) fail('stale');
      return dimension;
    }
    /** @param {Vector} position */
    function read(position) {
      if (!dimension || !live()) fail('stale');
      if (Math.abs(position.x) > 33554431 || Math.abs(position.z) > 33554431) fail('outOfBounds');
      const key = `${position.x},${position.y},${position.z}`;
      const existing = cells.get(key);
      if (existing) return existing;
      if (cells.size >= maxCells) fail('queryLimit');
      let stateId = 0;
      if (position.y >= dimension.minY && position.y < dimension.minY + dimension.worldHeight) {
        const observed = world.readBlock(position, context);
        if (!observed.value) fail(observed.reason === 'unloaded' ? 'unloaded' : observed.reason === 'outOfBounds' ? 'outOfBounds' : 'stale');
        if (observed.stateRevision !== revision || observed.epoch !== context.epoch || observed.dimensionEpoch !== context.dimensionEpoch) fail('stale');
        stateId = observed.value.stateId;
      }
      const value = Object.freeze({ position: Object.freeze({ ...position }), stateId, rule: rules.stateById(stateId), motion: physics.stateById(stateId) });
      cells.set(key, value);
      if (!live()) fail('stale');
      return value;
    }
    /** @param {()=>boolean} source */
    function retainSource(source) {
      if (!synchronous(source) || !live()) fail('stale');
      sources.push(source);
    }
    /** @param {string} registryRef @param {string} tagRef */
    function tag(registryRef, tagRef) {
      const key = `${registryRef}/${tagRef}`, existing = tags.get(key);
      if (existing) return existing;
      if (!live()) fail('stale');
      const state = world.readTag({ registryRef, tagRef }, context);
      if (!state.value || !state.binding) fail(state.reason === 'stale' ? 'stale' : 'tagsUnavailable', tagRef);
      if (!binding || state.binding.sessionRef !== binding.sessionRef || state.binding.epoch !== binding.epoch || state.binding.configurationEpoch !== binding.configurationEpoch) fail('stale');
      const value = Object.freeze({ ...state.value, memberIds: Object.freeze([...state.value.memberIds]), memberRefs: Object.freeze([...state.value.memberRefs]) });
      retainSource(state.isCurrent);
      tags.set(key, value);
      return value;
    }
    /** @param {import('../contracts/block-motion.js').FluidContactInput} input */
    function contact(input) {
      const state = world.readFluidContact(input, context);
      if (state.status !== 'calculated' || state.touching === null || state.depth === null || !state.velocity || !state.push) fail(state.reason ?? 'stale');
      if (!binding || state.stateRevision !== revision || !state.binding || bindingFields.some(key => Reflect.get(/** @type {object} */ (state.binding), key) !== Reflect.get(/** @type {object} */ (binding), key))) fail('stale');
      retainSource(state.isCurrent);
      return Object.freeze({ touching: state.touching, depth: state.depth, velocity: state.velocity, push: state.push });
    }
    /** @param {Bounds} box @param {(cell:ReturnType<typeof read>)=>void} visit @param {number} [inset] */
    function scan(box, visit, inset = 0) {
      const minima = [Math.floor(box.minX + inset), Math.floor(box.minY + inset), Math.floor(box.minZ + inset)];
      const maxima = [Math.ceil(box.maxX - inset), Math.ceil(box.maxY - inset), Math.ceil(box.maxZ - inset)];
      const volume = (maxima[0] - minima[0]) * (maxima[1] - minima[1]) * (maxima[2] - minima[2]);
      if (!Number.isSafeInteger(volume) || volume < 0 || volume > maxCells) fail('queryLimit');
      for (let x = minima[0]; x < maxima[0]; x++) for (let y = minima[1]; y < maxima[1]; y++) for (let z = minima[2]; z < maxima[2]; z++) visit(read({ x, y, z }));
    }
    /** @template T @param {T} value */
    function complete(value) {
      if (!current()) fail('stale');
      return Object.freeze({ status: /** @type {const} */ ('calculated'), value, binding, stateRevision: revision, reason: null, detail: null, isCurrent: current });
    }
    function unknown() {
      // 某个后续来源缺失时，旧世界或标签的具体失败原因不能作为当前结果。
      if (reason !== 'stale' && binding && !current()) { reason = 'stale'; detail = null; }
      return Object.freeze({ status: /** @type {const} */ ('unknown'), value: null, binding, stateRevision: revision, reason, detail, isCurrent: () => false });
    }
    return { marker, start, read, tag, contact, scan, fail, complete, unknown };
  }

  /** @param {import('../contracts/player-entity.js').PlayerEntitySnapshot} player @param {import('../contracts/physics-context.js').PhysicsReadContext} context @param {import('../contracts/player-environment.js').PlayerEnvironmentInput} raw */
  function query(player, context, raw) {
    if (!raw || typeof raw !== 'object' || types.isProxy(raw)) throw new TypeError('玩家环境选项需要普通数据对象。');
    const allowed = ['fallDistance', 'descending', 'leatherBoots', 'ultrawarm', 'supportingBlockPos', 'applyFluidPush', 'isCurrent', 'position', 'bounds', 'velocity', 'gliding'];
    const keys = Reflect.ownKeys(raw);
    if (keys.some(key => typeof key !== 'string' || !allowed.includes(key))) throw new TypeError('玩家环境选项包含未知字段。');
    const input = /** @type {import('../contracts/player-environment.js').PlayerEnvironmentInput} */ (/** @type {unknown} */ (readDataRecord(raw, /** @type {string[]} */ (keys))));
    const qualification = typeof input.isCurrent === 'function' ? /** @type {()=>boolean} */ (input.isCurrent) : () => false;
    const source = reader(context, qualification);
    try {
      source.start();
      if (!player || ['sessionRef', 'epoch', 'configurationEpoch', 'dimensionEpoch', 'entityRevision'].some(key => Reflect.get(player.scope, key) !== Reflect.get(context, key))) source.fail('stale');
      if (!player.coverage.player || !player.position.replyCompleted) source.fail('positionUnavailable');
      const playerBounds = player.body.boundingBox ?? source.fail('positionUnavailable');
      if (input.fallDistance === null || input.fallDistance === undefined) source.fail('fallDistanceUnavailable');
      if (typeof input.fallDistance !== 'number' || !Number.isFinite(input.fallDistance) || input.fallDistance < 0) throw new TypeError('当前下落距离必须是有限非负数。');
      if (typeof input.descending !== 'boolean') source.fail('descendingUnavailable');
      if (typeof input.ultrawarm !== 'boolean') source.fail('dimensionPropertiesUnavailable');
      if (input.supportingBlockPos === undefined) source.fail('supportUnavailable');
      if (typeof input.applyFluidPush !== 'boolean') throw new TypeError('环境重查须明确本次是否施加流体推动。');
      if (input.gliding !== undefined && typeof input.gliding !== 'boolean') throw new TypeError('滑翔状态必须为明确布尔值。');
      const initial = vector({ x: player.position.position.x, y: player.position.position.y, z: player.position.position.z });
      const position = input.position === undefined ? initial : vector(input.position);
      if (input.bounds !== undefined && input.position === undefined) throw new TypeError('目标身体范围需要明确目标坐标。');
      const body = input.bounds === undefined ? translated(playerBounds, { x: position.x - initial.x, y: position.y - initial.y, z: position.z - initial.z }) : bounds(input.bounds);
      const velocity = vector(input.velocity ?? player.position.velocity);
      const supporting = input.supportingBlockPos === null ? null : vector(input.supportingBlockPos, true);
      const current = source.read(blockPosition(position));
      /** @param {number} offset */
      function onPosition(offset) {
        if (!supporting) return Object.freeze({ x: Math.floor(position.x), y: Math.floor(position.y - offset), z: Math.floor(position.z) });
        if (offset <= f(1e-5)) return supporting;
        const block = source.read(supporting);
        const fence = offset <= 0.5 && source.tag('minecraft:block', 'minecraft:fences').memberIds.includes(block.rule.blockId);
        const wall = source.tag('minecraft:block', 'minecraft:walls').memberIds.includes(block.rule.blockId);
        return fence || wall || block.rule.name.endsWith('_fence_gate') ? supporting : Object.freeze({ x: supporting.x, y: Math.floor(position.y - offset), z: supporting.z });
      }
      const movement = source.read(onPosition(f(0.500001))), legacy = source.read(onPosition(f(0.2)));
      const efficiency = player.attributes.attributes.find(attribute => attribute.key === 'generic.movement_efficiency')?.value ?? source.fail('attributeUnavailable', 'generic.movement_efficiency');
      if (!Number.isFinite(efficiency)) source.fail('attributeUnavailable', 'generic.movement_efficiency');
      const gliding = input.gliding ?? player.metadataFlags.shared.fallFlying;
      const rawSpeedFactor = ['minecraft:water', 'minecraft:bubble_column'].includes(current.rule.name) || current.motion.speedFactor !== 1 ? current.motion.speedFactor : movement.motion.speedFactor;
      const speedFactor = player.abilities.client.flying || gliding ? 1 : f(rawSpeedFactor + f(f(efficiency) * f(1 - rawSpeedFactor)));
      const jumpFactor = current.motion.jumpFactor === 1 ? movement.motion.jumpFactor : current.motion.jumpFactor;
      const waterIds = source.tag('minecraft:fluid', 'minecraft:water').memberIds;
      const lavaIds = source.tag('minecraft:fluid', 'minecraft:lava').memberIds;
      const pushAllowed = input.applyFluidPush && !player.abilities.client.flying;
      const water = source.contact({ bounds: body, velocity, fluidTypeIds: waterIds, pushAllowed, flowFactor: 0.014, player: true });
      const lava = source.contact({ bounds: body, velocity: water.velocity, fluidTypeIds: lavaIds, pushAllowed, flowFactor: input.ultrawarm ? 0.007 : 0.0023333333333333335, player: true });
      const above = source.read({ ...current.position, y: current.position.y + 1 });
      let climbing = false;
      if (player.abilities.gamemode !== 3) {
        climbing = source.tag('minecraft:block', 'minecraft:climbable').memberIds.includes(current.rule.blockId);
        if (!climbing && current.rule.name.endsWith('_trapdoor') && current.rule.properties.open === 'true') {
          const below = source.read({ ...current.position, y: current.position.y - 1 });
          climbing = below.rule.name === 'minecraft:ladder' && below.rule.properties.facing === current.rule.properties.facing;
        }
      }
      const powderMob = source.tag('minecraft:entity_type', 'minecraft:powder_snow_walkable_mobs').memberRefs.includes('minecraft:player');
      if (!powderMob && typeof input.leatherBoots !== 'boolean') source.fail('equipmentUnavailable', 'feet');
      const powderSnowWalkable = powderMob || input.leatherBoots === true;
      /** @type {PendingResponse[]} */ const pendingResponses = [];
      const seen = new Set();
      /** @param {ReturnType<typeof source.read>} block @param {import('../contracts/player-environment.js').BlockResponseKind} kind */
      function pending(block, kind) {
        const key = `${kind}/${block.position.x},${block.position.y},${block.position.z}`;
        if (seen.has(key)) return;
        seen.add(key); pendingResponses.push(Object.freeze({ kind, position: block.position, stateId: block.stateId }));
      }
      if (legacy.rule.name === 'minecraft:slime_block') pending(legacy, 'slime');
      if (legacy.rule.name.endsWith('_bed')) pending(legacy, 'bed');
      source.scan(body, block => {
        switch (block.rule.name) {
          case 'minecraft:honey_block': pending(block, 'honey'); break;
          case 'minecraft:cobweb': pending(block, 'cobweb'); break;
          case 'minecraft:sweet_berry_bush': pending(block, 'sweetBerryBush'); break;
          case 'minecraft:powder_snow': pending(block, 'powderSnow'); break;
          case 'minecraft:bubble_column': pending(block, 'bubbleColumn'); break;
        }
      }, 0.001);
      /** @param {ReturnType<typeof source.read>} block */
      const publicBlock = block => Object.freeze({ position: block.position, stateId: block.stateId, name: block.rule.name, properties: block.rule.properties });
      const medium = water.touching ? /** @type {const} */ ('water') : lava.touching ? /** @type {const} */ ('lava') : /** @type {const} */ ('air');
      return source.complete(Object.freeze({ position, bounds: body, velocity: lava.velocity, friction: movement.motion.friction, rawSpeedFactor, speedFactor, jumpFactor,
        currentBlock: publicBlock(current), movementBlock: publicBlock(movement), legacyBlock: publicBlock(legacy), currentFluid: current.motion.fluid, aboveFluid: above.motion.fluid,
        water: Object.freeze({ touching: water.touching, depth: water.depth, push: water.push }), lava: Object.freeze({ touching: lava.touching, depth: lava.depth, push: lava.push }),
        medium, fluidHeight: medium === 'water' ? water.depth : medium === 'lava' ? lava.depth : 0, fluidAbove: waterIds.includes(above.motion.fluid?.typeId ?? 0),
        climbing, scaffolding: current.rule.name === 'minecraft:scaffolding', inPowderSnow: current.rule.name === 'minecraft:powder_snow', powderSnowWalkable,
        collisionContext: Object.freeze({ entityBottom: body.minY, descending: input.descending, fallDistance: input.fallDistance, canWalkOnPowderSnow: powderSnowWalkable, canStandOnWater: false, canStandOnLava: false }),
        pendingResponses: Object.freeze(pendingResponses) }));
    } catch (error) { if (error !== source.marker) throw error; return source.unknown(); }
  }

  /** @param {Bounds} raw @param {Context} context */
  function queryLiquid(raw, context) {
    const box = bounds(raw), source = reader(context);
    try {
      source.start();
      let containsLiquid = false;
      source.scan(box, cell => { if (cell.motion.fluid !== null) containsLiquid = true; });
      return source.complete(containsLiquid);
    } catch (error) { if (error !== source.marker) throw error; return source.unknown(); }
  }

  /** @param {import('../contracts/player-environment.js').PlayerSupportInput} raw @param {Context} context */
  function querySupport(raw, context) {
    const input = readDataRecord(raw, ['position', 'bounds', 'collisionContext']);
    const position = vector(input.position), box = bounds(input.bounds), source = reader(context);
    try {
      source.start();
      const minima = [Math.floor(box.minX - epsilon) - 1, Math.floor(box.minY - epsilon) - 1, Math.floor(box.minZ - epsilon) - 1];
      const maxima = [Math.floor(box.maxX + epsilon) + 1, Math.floor(box.maxY + epsilon) + 1, Math.floor(box.maxZ + epsilon) + 1];
      const volume = (maxima[0] - minima[0] + 1) * (maxima[1] - minima[1] + 1) * (maxima[2] - minima[2] + 1);
      if (!Number.isSafeInteger(volume) || volume > maxCells) source.fail('queryLimit');
      /** @type {Vector|null} */ let support = null;
      let bestDistance = Number.MAX_VALUE;
      for (let z = minima[2]; z <= maxima[2]; z++) for (let y = minima[1]; y <= maxima[1]; y++) for (let x = minima[0]; x <= maxima[0]; x++) {
        const edges = Number(x === minima[0] || x === maxima[0]) + Number(y === minima[1] || y === maxima[1]) + Number(z === minima[2] || z === maxima[2]);
        if (edges === 3) continue;
        const cell = source.read({ x, y, z });
        if (edges === 2 && cell.rule.name !== 'minecraft:moving_piston') continue;
        const shape = rules.collisionAt(cell.stateId, cell.position, /** @type {import('../contracts/block-rules.js').BlockCollisionContext|null} */ (input.collisionContext));
        const parts = shape.boxes ?? source.fail(shape.reason ?? 'contextUnavailable', cell.rule.name);
        if (edges === 1 && !parts.some(part => part.minX < 0 || part.minY < 0 || part.minZ < 0 || part.maxX > 1 || part.maxY > 1 || part.maxZ > 1)) continue;
        let intersects = false;
        for (const part of parts) {
          const overlap = [Math.min(box.maxX, part.maxX + x) - Math.max(box.minX, part.minX + x),
            Math.min(box.maxY, part.maxY + y) - Math.max(box.minY, part.minY + y), Math.min(box.maxZ, part.maxZ + z) - Math.max(box.minZ, part.minZ + z)];
          if (overlap.some(amount => amount <= 0)) continue;
          const cube = parts.length === 1 && part.minX === 0 && part.minY === 0 && part.minZ === 0 && part.maxX === 1 && part.maxY === 1 && part.maxZ === 1;
          if (!cube && overlap.some(amount => amount <= epsilon)) source.fail('collisionPrecisionUnavailable', cell.rule.name);
          intersects = true; break;
        }
        if (!intersects) continue;
        const dx = x + 0.5 - position.x, dy = y + 0.5 - position.y, dz = z + 0.5 - position.z;
        const distance = dx * dx + dy * dy + dz * dz;
        if (distance < bestDistance || distance === bestDistance && (support === null || comparePositions(support, cell.position) < 0)) {
          support = cell.position; bestDistance = distance;
        }
      }
      return source.complete(support);
    } catch (error) { if (error !== source.marker) throw error; return source.unknown(); }
  }
  return Object.freeze({ query, queryLiquid, querySupport });
}
