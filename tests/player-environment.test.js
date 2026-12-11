import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerEnvironment } from '../src/physics/playerEnvironment.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerLogin } from './helpers/playerIdentity.js';

/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../src/contracts/player-environment.js').PlayerEnvironmentInput} Input */
const stateCache = new Map();
/** @param {string} name @param {Record<string,string>} [properties] */
function state(name, properties = {}) {
  const canonical = `minecraft:${name}`, key = canonical + JSON.stringify(properties);
  if (stateCache.has(key)) return /** @type {number} */ (stateCache.get(key));
  for (let stateId = 0; stateId < minecraftBlockRules.stateCount; stateId++) {
    const rule = minecraftBlockRules.stateById(stateId);
    if (rule.name === canonical && Object.entries(properties).every(([key, value]) => rule.properties[key] === value)) {
      stateCache.set(key, stateId); return stateId;
    }
  }
  throw new Error(`没有匹配的方块状态 ${key}`);
}

/** @param {import('node:test').TestContext} t @param {number} [maxCells] */
function fixture(t, maxCells) {
  const clock = new FakeClock(), controller = new AbortController();
  const scope = { sessionRef: 'environment', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 };
  const binding = { sessionRef: scope.sessionRef, epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, worldRevision: 1 };
  const context = Object.freeze({ ...scope, executionGeneration: 1, clock, signal: controller.signal, deadlineMonoMs: 50 });
  const identity = playerLogin({ scope });
  const player = createPlayerEntity({ identityInput: identity, clock, isCurrent: () => !controller.signal.aborted,
    onPositionInvalidation: () => true, onDeath: () => true });
  t.after(() => { player.dispose(); controller.abort(); });
  let sequence = 1, revision = 0, tagRevision = 0, eligible = true;
  player.applyAbilities({ sequence: ++sequence, flags: 0, flyingSpeed: Math.fround(0.05), walkingSpeed: Math.fround(0.1) });
  player.applyHealth({ sequence: ++sequence, health: 20, food: 20, saturation: 5 });
  player.applyPosition({ sequence: ++sequence, teleportId: 1, flags: 0, x: 0.5, y: 64, z: 0.5, yaw: 0, pitch: 0 }).complete();
  /** @type {Map<string,number>} */ const cells = new Map();
  const missing = new Set();
  /** @type {string[]} */ const reads = [];
  /** @type {Map<string,{ids:number[],refs:string[]}>} */ const tags = new Map([
    ['minecraft:fluid/minecraft:water', { ids: [1, 2], refs: ['minecraft:flowing_water', 'minecraft:water'] }],
    ['minecraft:fluid/minecraft:lava', { ids: [3, 4], refs: ['minecraft:flowing_lava', 'minecraft:lava'] }],
    ['minecraft:block/minecraft:climbable', { ids: ['ladder', 'vine', 'scaffolding'].map(name => minecraftBlockRules.stateById(state(name)).blockId), refs: [] }],
    ['minecraft:block/minecraft:fences', { ids: [minecraftBlockRules.stateById(state('oak_fence')).blockId], refs: [] }],
    ['minecraft:block/minecraft:walls', { ids: [minecraftBlockRules.stateById(state('cobblestone_wall')).blockId], refs: [] }],
    ['minecraft:entity_type/minecraft:powder_snow_walkable_mobs', { ids: [], refs: [] }]
  ]);
  /** @param {import('../src/contracts/kernel.js').WorldReadContext} candidate */
  const alive = candidate => candidate === context && eligible && !controller.signal.aborted && clock.nowMonoMs() < context.deadlineMonoMs;
  const world = {
    readDimension: /** @param {import('../src/contracts/kernel.js').WorldReadContext} candidate */ candidate => {
      const valid = alive(candidate);
      return { value: valid ? identity.resolvedDimension : null, reason: valid ? null : /** @type {const} */ ('stale'),
        coverage: { binding, dimensionRef: identity.resolvedDimension.dimensionRef }, stateRevision: revision, sampledMonoMs: clock.nowMonoMs(), epoch: 1, dimensionEpoch: 1 };
    },
    readBlock: /** @param {Position} position @param {import('../src/contracts/kernel.js').WorldReadContext} candidate */ (position, candidate) => {
      const key = `${position.x},${position.y},${position.z}`; reads.push(key);
      const loaded = !missing.has(key), valid = alive(candidate), stateId = cells.get(key) ?? 0;
      return { value: valid && loaded ? { position, stateId, rule: minecraftBlockRules.stateById(stateId), biomeId: 0, biomeRef: 'minecraft:plains',
        skyLight: null, blockLight: null, blockEntityInput: null, blockEntityInputCoverage: /** @type {const} */ ('notListed') } : null,
      reason: valid ? loaded ? null : /** @type {const} */ ('unloaded') : /** @type {const} */ ('stale'), coverage: null,
      stateRevision: revision, sampledMonoMs: clock.nowMonoMs(), epoch: 1, dimensionEpoch: 1 };
    },
    hasColumn: () => true
  };
  const fluids = createFluidEnvironmentQuery({ world, physics: minecraftBlockMotion, clock });
  const ports = { ...world,
    readTag: /** @param {import('../src/contracts/server-tags.js').TagQuery} query @param {import('../src/contracts/kernel.js').WorldReadContext} candidate */ (query, candidate) => {
      const source = tags.get(`${query.registryRef}/${query.tagRef}`), sampled = tagRevision, valid = alive(candidate);
      return { value: source && valid ? { ...query, memberIds: source.ids, memberRefs: source.refs } : null, binding,
        stateRevision: tagRevision, sampledMonoMs: clock.nowMonoMs(), reason: valid ? source ? null : /** @type {const} */ ('registryUnavailable') : /** @type {const} */ ('stale'),
        isCurrent: () => alive(candidate) && tagRevision === sampled };
    },
    readFluidContact: fluids.queryContact
  };
  const service = createPlayerEnvironment({ world: ports, physics: minecraftBlockMotion, rules: minecraftBlockRules, clock, validateRead: alive, maxCells });
  /** @param {Partial<Input>} [overrides] */
  function input(overrides = {}) {
    const snapshot = player.snapshot();
    return { snapshot, options: { fallDistance: 0, descending: false, leatherBoots: false, ultrawarm: false, supportingBlockPos: null,
      applyFluidPush: true, isCurrent: () => eligible && player.snapshot().position.revision === snapshot.position.revision && player.snapshot().attributes.lastSequence === snapshot.attributes.lastSequence, ...overrides } };
  }
  /** @param {Partial<Input>} [overrides] */
  function query(overrides) { const request = input(overrides); return service.query(request.snapshot, context, request.options); }
  /** @param {Position} position */
  function move(position) { player.physicalPort.update({ position: { ...position, yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 } }); }
  /** @param {string} key @param {number} stateId */
  function block(key, stateId) { cells.set(key, stateId); revision++; }
  return { clock, controller, context, binding, player, ports, service, cells, missing, reads, tags, input, query, move, block,
    update: () => { revision++; }, updateTags: () => { tagRevision++; }, invalidate: () => { eligible = false; },
    /** @param {number} efficiency */ efficiency: efficiency => player.applyAttributes({ sequence: ++sequence, properties: [{ key: 'generic.movement_efficiency', value: efficiency, modifiers: [] }] }),
    fly: () => player.applyAbilities({ sequence: ++sequence, flags: 2, flyingSpeed: Math.fround(0.05), walkingSpeed: Math.fround(0.1) }) };
}

test('摩擦与速度跳跃fallback采样0.500001f，legacy单独采样0.2f并应用movement_efficiency', t => {
  const f = fixture(t);
  f.move({ x: 0.5, y: 64.4, z: 0.5 });
  f.block('0,63,0', state('honey_block'));
  f.efficiency(0.5);
  const result = f.query();
  assert.equal(result.status, 'calculated'); assert.ok(result.value);
  assert.deepEqual(result.value.movementBlock.position, { x: 0, y: 63, z: 0 });
  assert.deepEqual(result.value.legacyBlock.position, { x: 0, y: 64, z: 0 });
  assert.equal(result.value.friction, minecraftBlockMotion.stateById(state('honey_block')).friction);
  assert.equal(result.value.jumpFactor, Math.fround(0.5));
  const raw = Math.fround(0.4);
  assert.equal(result.value.rawSpeedFactor, raw);
  assert.equal(result.value.speedFactor, Math.fround(raw + Math.fround(Math.fround(0.5) * Math.fround(1 - raw))));
  assert.equal(result.isCurrent(), true);
});

test('支撑记录保留x/z，fence仅legacy保持原y，wall与fence gate也用于摩擦位置', t => {
  for (const name of ['oak_fence', 'cobblestone_wall', 'oak_fence_gate']) {
    const f = fixture(t);
    f.move({ x: 0.5, y: 64.75, z: 0.5 });
    f.block('2,63,3', state(name));
    const result = f.query({ supportingBlockPos: { x: 2, y: 63, z: 3 } });
    assert.equal(result.status, 'calculated'); assert.ok(result.value);
    assert.deepEqual(result.value.legacyBlock.position, { x: 2, y: 63, z: 3 });
    assert.deepEqual(result.value.movementBlock.position, { x: 2, y: name === 'oak_fence' ? 64 : 63, z: 3 });
  }
});

test('当前water与bubble_column跳过下方速度系数，飞行和滑翔使用1', t => {
  for (const name of ['water', 'bubble_column']) {
    const f = fixture(t);
    f.block('0,64,0', state(name)); f.block('0,63,0', state('soul_sand'));
    const result = f.query(); assert.ok(result.value);
    assert.equal(result.value.rawSpeedFactor, 1); assert.equal(result.value.speedFactor, 1);
    assert.equal(result.value.pendingResponses.some(response => response.kind === 'bubbleColumn'), name === 'bubble_column');
  }
  const f = fixture(t);
  f.block('0,63,0', state('soul_sand'));
  assert.equal(f.query().value?.speedFactor, Math.fround(0.4));
  assert.equal(f.query({ gliding: true }).value?.speedFactor, 1);
  f.fly(); assert.equal(f.query().value?.speedFactor, 1);
});

test('流体选择使用当前标签，水后熔岩顺序传递速度，碰撞后重查与飞行撤销推动', t => {
  const f = fixture(t);
  /** @type {import('../src/contracts/block-motion.js').FluidContactInput[]} */ const calls = [];
  f.ports.readFluidContact = (input, context) => {
    calls.push(input);
    const changed = { x: input.velocity.x + (input.pushAllowed ? input.fluidTypeIds.includes(2) ? 0.1 : 0.2 : 0), y: input.velocity.y, z: input.velocity.z };
    return Object.freeze({ status: /** @type {const} */ ('calculated'), touching: true, depth: input.fluidTypeIds.includes(2) ? 0.7 : 0.4, flowCount: 1,
      velocity: changed, push: { x: changed.x - input.velocity.x, y: 0, z: 0 }, binding: f.binding, stateRevision: f.ports.readDimension(context).stateRevision,
      reason: null, isCurrent: () => true });
  };
  const first = f.query({ ultrawarm: true }); assert.ok(first.value);
  assert.deepEqual(calls.map(call => call.fluidTypeIds), [[1, 2], [3, 4]]);
  assert.equal(calls[0].flowFactor, 0.014); assert.equal(calls[1].flowFactor, 0.007);
  assert.equal(calls[1].velocity.x, 0.1); assert.equal(first.value.velocity.x, 0.1 + 0.2);
  assert.equal(first.value.medium, 'water'); assert.equal(first.value.fluidHeight, 0.7);
  calls.length = 0;
  f.query({ applyFluidPush: false }); assert.ok(calls.every(call => !call.pushAllowed));
  assert.equal(calls[1].flowFactor, 0.0023333333333333335);
  f.fly(); calls.length = 0; f.query(); assert.ok(calls.every(call => !call.pushAllowed));
  f.tags.set('minecraft:fluid/minecraft:water', { ids: [4], refs: ['minecraft:lava'] });
  calls.length = 0; f.query(); assert.deepEqual(calls[0].fluidTypeIds, [4]);
});

test('标签资格只随来源数量复核，扩大身体格子扫描仍发布同一修订', t => {
  const f = fixture(t), original = f.ports.readTag;
  let lookups = 0, checks = 0;
  f.ports.readTag = (input, context) => {
    const observed = original(input, context); lookups++;
    return { ...observed, isCurrent: () => { checks++; return observed.isCurrent(); } };
  };
  const totals = [];
  for (const edge of [0.8, 4.8]) {
    lookups = 0; checks = 0;
    const result = f.query({ position: { x: 0.5, y: 64, z: 0.5 },
      bounds: { minX: 0.2, minY: 64, minZ: 0.2, maxX: edge, maxY: 65.8, maxZ: edge } });
    assert.equal(result.status, 'calculated'); assert.equal(result.value?.medium, 'air');
    assert.ok(lookups > 0 && checks >= lookups);
    totals.push({ lookups, checks });
    f.updateTags(); assert.equal(result.isCurrent(), false);
  }
  assert.deepEqual(totals[1], totals[0]);
});

test('末次维度读取同步撤销已采集标签或外层资格时，环境结果失效', t => {
  for (const change of ['tag', 'qualification']) {
    const f = fixture(t), readTag = f.ports.readTag, readDimension = f.ports.readDimension;
    let armed = false, qualified = true;
    f.ports.readTag = (request, context) => {
      if (request.tagRef === 'minecraft:powder_snow_walkable_mobs') armed = true;
      return readTag(request, context);
    };
    f.ports.readDimension = context => {
      const result = readDimension(context);
      if (armed) { armed = false; if (change === 'tag') f.updateTags(); else qualified = false; }
      return result;
    };
    const result = f.query({ isCurrent: () => qualified });
    assert.equal(result.status, 'unknown'); assert.equal(result.reason, 'stale');
    assert.equal(result.value, null); assert.equal(result.isCurrent(), false);
  }
});

test('流体查询期间撤销先前标签时，完整或缺失格子的结果都以失效收尾', t => {
  for (const missing of [false, true]) {
    const f = fixture(t), original = f.ports.readFluidContact;
    f.ports.readFluidContact = (input, context) => {
      f.updateTags();
      if (missing) f.missing.add('0,64,0');
      return original(input, context);
    };
    const result = f.query();
    assert.equal(result.status, 'unknown'); assert.equal(result.reason, 'stale');
    assert.equal(result.value, null); assert.equal(result.detail, null);
  }
});

test('碰撞后目标身体重新查询上方流体与攀爬，旧身体和玩家快照保持原状态', t => {
  const f = fixture(t), before = f.player.snapshot();
  f.block('3,64,0', state('ladder', { facing: 'north' }));
  f.block('3,65,0', state('water'));
  const result = f.query({ position: { x: 3.5, y: 64, z: 0.5 }, applyFluidPush: false }); assert.ok(result.value);
  assert.ok(before.body.boundingBox);
  assert.equal(result.value.climbing, true); assert.equal(result.value.fluidAbove, true);
  assert.equal(result.value.bounds.minX, before.body.boundingBox.minX + 3);
  assert.deepEqual(f.player.snapshot(), before);
});

test('攀爬采用标签与同向开启活板门梯子，脚手架和皮靴粉雪资格独立表达', t => {
  const f = fixture(t);
  for (const [open, ladderFacing, expected] of [['true', 'north', true], ['false', 'north', false], ['true', 'south', false]]) {
    f.block('0,64,0', state('oak_trapdoor', { open: String(open), facing: 'north' }));
    f.block('0,63,0', state('ladder', { facing: String(ladderFacing) }));
    assert.equal(f.query().value?.climbing, expected);
  }
  f.block('0,64,0', state('scaffolding'));
  assert.equal(f.query().value?.scaffolding, true); assert.equal(f.query().value?.climbing, true);
  f.block('0,64,0', state('powder_snow'));
  assert.equal(f.query().value?.powderSnowWalkable, false);
  const leather = f.query({ leatherBoots: true }); assert.ok(leather.value);
  assert.equal(leather.value.collisionContext.canWalkOnPowderSnow, true);
  assert.equal(leather.value.inPowderSnow, true);
  assert.ok(leather.value.pendingResponses.some(response => response.kind === 'powderSnow'));
  f.tags.set('minecraft:entity_type/minecraft:powder_snow_walkable_mobs', { ids: [], refs: ['minecraft:player'] });
  assert.equal(f.query({ leatherBoots: null }).value?.powderSnowWalkable, true);
});

test('未装配方块响应逐格保留，整块液体扫描不将浅液面当空格', t => {
  const f = fixture(t);
  f.block('0,63,0', state('slime_block')); f.block('0,64,0', state('cobweb'));
  const result = f.query(); assert.ok(result.value);
  assert.deepEqual(result.value.pendingResponses.map(response => response.kind), ['slime', 'cobweb']);
  const box = { minX: 0.2, minY: 64.8, minZ: 0.2, maxX: 0.8, maxY: 64.9, maxZ: 0.8 };
  f.block('0,64,0', state('water', { level: '7' }));
  const liquid = f.service.queryLiquid(box, f.context);
  assert.equal(liquid.status, 'calculated'); assert.equal(liquid.value, true);
  f.block('0,64,0', state('air'));
  assert.equal(liquid.isCurrent(), false);
  assert.equal(f.service.queryLiquid(box, f.context).value, false);
});

test('来源、资格、缺失数据、未加载格与预算分别返回具体unknown并丢弃计算前缀', t => {
  const f = fixture(t);
  for (const [key, expected] of [['fallDistance', 'fallDistanceUnavailable'], ['descending', 'descendingUnavailable'],
    ['ultrawarm', 'dimensionPropertiesUnavailable'], ['leatherBoots', 'equipmentUnavailable'], ['supportingBlockPos', 'supportUnavailable']]) {
    const result = f.query({ [key]: undefined }); assert.equal(result.reason, expected); assert.equal(result.value, null);
  }
  f.missing.add('0,63,0'); assert.equal(f.query().reason, 'unloaded'); f.missing.clear();
  const old = f.query(); f.update(); assert.equal(old.isCurrent(), false);
  const tag = f.query(); f.updateTags(); assert.equal(tag.isCurrent(), false);
  const qualified = f.query(); f.invalidate(); assert.equal(qualified.isCurrent(), false);
  assert.equal(f.query().reason, 'stale');
  const limited = fixture(t, 1); assert.equal(limited.query().reason, 'queryLimit');
  const expired = fixture(t); expired.clock.advanceTo(50); assert.equal(expired.query().reason, 'stale');
  const copied = fixture(t), request = copied.input();
  assert.equal(copied.service.query(request.snapshot, { ...copied.context }, request.options).reason, 'stale');
});

test('支撑薄片按方块中心距离选择，同距按y/z/x较大者收敛，半砖与未知分别处理', t => {
  const f = fixture(t);
  for (const x of [0, 1]) for (const z of [0, 1]) f.block(`${x},63,${z}`, state('stone'));
  const collisionContext = { entityBottom: 64, descending: false, fallDistance: 0, canWalkOnPowderSnow: false, canStandOnWater: false, canStandOnLava: false };
  const input = { position: { x: 1, y: 64, z: 1 }, bounds: { minX: 0.7, minY: 63.999999, minZ: 0.7, maxX: 1.3, maxY: 64, maxZ: 1.3 }, collisionContext };
  const result = f.service.querySupport(input, f.context);
  assert.equal(result.status, 'calculated'); assert.deepEqual(result.value, { x: 1, y: 63, z: 1 });
  f.missing.add('1,63,1'); assert.equal(f.service.querySupport(input, f.context).reason, 'unloaded'); f.missing.clear();
  f.cells.clear(); f.update();
  assert.equal(f.service.querySupport(input, f.context).status, 'calculated');
  assert.equal(f.service.querySupport(input, f.context).value, null);
  f.block('0,63,0', state('smooth_stone_slab', { type: 'bottom', waterlogged: 'false' }));
  const slab = f.service.querySupport({ position: { x: 0.5, y: 63.5, z: 0.5 },
    bounds: { minX: 0.2, minY: 63.499999, minZ: 0.2, maxX: 0.8, maxY: 63.5, maxZ: 0.8 }, collisionContext }, f.context);
  assert.deepEqual(slab.value, { x: 0, y: 63, z: 0 });
});

test('支撑查询保持动态形状与微小Voxel重叠的未知，失效读与非法选项不能返回候选', t => {
  const f = fixture(t);
  const collisionContext = { entityBottom: 64, descending: false, fallDistance: 0, canWalkOnPowderSnow: false, canStandOnWater: false, canStandOnLava: false };
  f.block('0,63,0', state('shulker_box'));
  const input = { position: { x: 0.5, y: 64, z: 0.5 }, bounds: { minX: 0.2, minY: 63.999999, minZ: 0.2, maxX: 0.8, maxY: 64, maxZ: 0.8 }, collisionContext };
  assert.equal(f.service.querySupport(input, f.context).reason, 'blockEntityShapeUnavailable');
  f.block('0,63,0', state('smooth_stone_slab', { type: 'bottom', waterlogged: 'false' }));
  assert.equal(f.service.querySupport({ ...input, bounds: { ...input.bounds, minY: 63.5 - 5e-8, maxY: 63.5 } }, f.context).reason, 'collisionPrecisionUnavailable');
  f.invalidate(); assert.equal(f.service.querySupport(input, f.context).reason, 'stale');
  const fresh = fixture(t), request = fresh.input();
  const getter = { ...request.options };
  Object.defineProperty(getter, 'fallDistance', { get() { assert.fail('不应读取访问器。'); }, enumerable: true });
  assert.throws(() => fresh.service.query(request.snapshot, fresh.context, getter));
  assert.throws(() => fresh.service.query(request.snapshot, fresh.context, new Proxy(request.options, { ownKeys() { assert.fail('不应枚举Proxy。'); } })));
});
