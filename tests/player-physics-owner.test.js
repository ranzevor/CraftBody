import test from 'node:test';
import assert from 'node:assert/strict';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { minecraftEntityMath, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { createBlockCollisionQuery } from '../src/physics/blockCollisionQuery.js';
import { createVoxelMovementResolver } from '../src/physics/voxelMovementResolver.js';
import { createWorldMovementQuery } from '../src/physics/worldMovementQuery.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { createPlayerEnvironment } from '../src/physics/playerEnvironment.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createPlayerControlInput } from '../src/physics/playerControlInput.js';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';
import { createPlayerPhysicsOwner } from '../src/physics/playerPhysicsOwner.js';
import { playerLogin } from './helpers/playerIdentity.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @param {string} name @param {Record<string,string>} [props] */
function stateId(name, props = {}) {
  const full = name.includes(':') ? name : 'minecraft:' + name;
  for (let id = 0; id < minecraftBlockRules.stateCount; id++) {
    const rule = minecraftBlockRules.stateById(id);
    if (rule.name === full && Object.entries(props).every(([key, value]) => rule.properties[key] === value)) return id;
  }
  throw new Error('找不到测试方块状态：' + full);
}

/** @param {{flatY?:number,columns?:readonly [number,number][],
 * seat?:()=>import('../src/contracts/kernel.js').Position|null|undefined}} [options] */
function fixture({ flatY = 63, columns = [[0, 0]], seat } = {}) {
  const clock = new FakeClock();
  clock.advanceTo(50);
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  let session = { sessionRef: 'phys', epoch: 1, dimensionEpoch: 1, executionGeneration: 1, state: 'ready', gameVersion: '1.21.1', dimensionRef: 'minecraft:overworld', isolated: false };
  const binding = Object.freeze({ sessionRef: 'phys', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, worldRevision: 1 });
  const dimension = Object.freeze({ sessionEpoch: 1, configurationEpoch: 1, dimensionRef: 'minecraft:overworld', dimensionTypeRef: 'minecraft:overworld', dimensionTypeId: 0, minY: 0, worldHeight: 256, logicalHeight: 256 });
  const contexts = createContextFactory({ sessionRef: 'phys', botRef: 'A', clock, getSnapshot: () => session, permissions: ['observe', 'motion', 'view'], cleanupTimeoutMs: 200, advanceExecution: () => {}, settleExecution: async () => true, isolate: () => { session = { ...session, state: 'isolated', isolated: true }; } });
  const physicsContexts = createPhysicsContexts({ clock, getSession: () => session, getEntityScope: () => player.binding });
  const identityInput = playerLogin({ scope: { sessionRef: 'phys', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 }, resolvedDimension: dimension });
  const player = createPlayerEntity({ identityInput, clock, isCurrent: () => !session.isolated, onPositionInvalidation: () => true, onDeath: () => true });
  player.applyAbilities({ sequence: 2, flags: 0, flyingSpeed: Math.fround(0.05), walkingSpeed: Math.fround(0.1) });
  player.applyHealth({ sequence: 3, health: 20, food: 20, saturation: 5 });

  let seq = 0;
  const world = createChunkWorld({ binding, dimension, biomeRefs: ['minecraft:plains'], blockStateCount: minecraftBlockRules.stateCount, blockRules: minecraftBlockRules, clock, isCurrent: () => true, validateRead: context => physicsContexts.validate(context).valid || contexts.validate(context).valid });
  const stoneId = stateId('stone');
  for (const [cx, cz] of columns) {
    const sections = Array.from({ length: 16 }, (_, s) => {
      const blockStates = new Uint32Array(4096);
      if (flatY >= 0 && Math.floor(flatY / 16) === s) {
        const ly = flatY % 16;
        for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) blockStates[ly * 256 + z * 16 + x] = stoneId;
      }
      return { nonAirBlockCount: 256, blockStates, biomes: new Uint32Array(64) };
    });
    world.replaceColumn({ x: cx, z: cz, sections, heightmaps: { type: 'compound', value: {} }, blockEntities: [], light: { sky: [], block: [] } }, ++seq);
  }
  world.applyBorder({ kind: 'initialize', centerX: 0, centerZ: 0, fromDiameter: 60000000, toDiameter: 60000000, durationMs: 0n, maxCoordinate: 29999984, warningBlocks: 5, warningTime: 15 }, ++seq);

  const entities = createEntityClientStore({ binding, types: minecraftEntityTypes, clock, isCurrent: () => true, validateRead: context => physicsContexts.validate(context).valid, localEntityId: player.snapshot().identity.entityId, math: minecraftEntityMath, shulkerSupplier: minecraftShulkerSupplier });
  if (!entities.clientPort) throw new Error('实体客户端端口缺失。');
  const entityCollisionQuery = createEntityCollisionQuery({ binding, world: world.readPort, entities: entities.clientPort, localEntityId: player.snapshot().identity.entityId, clock });
  const fluidQuery = createFluidEnvironmentQuery({ world: world.readPort, physics: minecraftBlockMotion, clock });

  const tags = {
    'minecraft:block/fences': { memberIds: [], memberRefs: [] },
    'minecraft:block/walls': { memberIds: [], memberRefs: [] },
    'minecraft:block/climbable': { memberIds: [minecraftBlockRules.stateById(stateId('ladder', { facing: 'north' })).blockId], memberRefs: ['minecraft:ladder'] },
    'minecraft:fluid/minecraft:water': { memberIds: [1, 2], memberRefs: ['minecraft:water', 'minecraft:flowing_water'] },
    'minecraft:fluid/minecraft:lava': { memberIds: [3, 4], memberRefs: ['minecraft:lava', 'minecraft:flowing_lava'] },
    'minecraft:entity_type/minecraft:powder_snow_walkable_mobs': { memberIds: [], memberRefs: [] }
  };

  /** @type {import('../src/contracts/player-environment.js').PlayerEnvironmentWorldPort & import('../src/contracts/player-physics.js').PhysicsWorldPort & Pick<import('../src/contracts/world-state.js').ChunkWorldReadPort,'readBorder'>} */
  const envWorld = {
    readDimension: world.readPort.readDimension,
    readBorder: world.readPort.readBorder,
    readBlock: world.readPort.readBlock,
    hasColumn: (x, z, context) => world.readPort.readDimension(context).value !== null ? world.readPort.hasColumn(x, z) : null,
    readDimensionProperties: context => {
      const dim = world.readPort.readDimension(context);
      return dim.value ? Object.freeze({ ...dim, value: Object.freeze({ ultrawarm: false }), reason: null }) : Object.freeze({ ...dim, value: null });
    },
    readTag: (query, context) => {
      const entry = tags[/** @type {keyof typeof tags} */ (`${query.registryRef}/${query.tagRef}`)] ?? { memberIds: [], memberRefs: [] };
      return Object.freeze({
        value: Object.freeze({ registryRef: query.registryRef, tagRef: query.tagRef, memberIds: Object.freeze([...entry.memberIds]), memberRefs: Object.freeze([...entry.memberRefs]) }),
        binding: Object.freeze({ sessionRef: 'phys', epoch: 1, configurationEpoch: 1 }),
        stateRevision: 1, sampledMonoMs: clock.nowMonoMs(), reason: null,
        isCurrent: () => physicsContexts.validate(context).valid
      });
    },
    readFluidContact: fluidQuery.queryContact
  };

  const blocks = createBlockCollisionQuery({ world: world.readPort, rules: minecraftBlockRules, clock });
  const movement = createWorldMovementQuery({ world: envWorld, blocks, resolver: createVoxelMovementResolver(), clock, readEntities: entityCollisionQuery.query });
  const environment = { ...createPlayerEnvironment({ world: envWorld, physics: minecraftBlockMotion, rules: minecraftBlockRules, clock, validateRead: context => physicsContexts.validate(context).valid }) };
  const playerInput = createPlayerControlInput({ clock, maxInputDurationMs: 250, validateLease: (lease, context, resources) => controls.controlPort.validateLease(lease, context, resources) });
  const controls = createControlArbiter({ clock, getSnapshot: () => session, validateContext: contexts.validate, writeFrame: playerInput.write, settleOwner: async () => ({ settled: true }), isolate: () => {}, maxInputDurationMs: 250, cleanupTimeoutMs: 200 });
  const motionSamples = createPlayerMotionSamples({ clock, getSession: () => session, getPlayer: player.snapshot, validateRead: physicsContexts.validate });
  let leatherBoots = false;
  const emptySlot = { kind: /** @type {const} */ ('empty'), value: null, reason: null, source: { sequence: 1, kind: /** @type {const} */ ('windowItems'), windowId: 0, stateId: 0, slot: 8 } };
  const owner = createPlayerPhysicsOwner({
    clock, player, world: envWorld, blocks, movement, environment, entityCollisions: entityCollisionQuery, rules: minecraftBlockRules,
    readEquipment: () => Object.freeze({
      status: 'complete', reason: null, selected: 0, revision: 1,
      slots: Object.freeze({
        main: { slot: 36, item: emptySlot, resolved: true }, off: { slot: 45, item: emptySlot, resolved: true },
        head: { slot: 5, item: emptySlot, resolved: true }, torso: { slot: 6, item: emptySlot, resolved: true },
        legs: { slot: 7, item: emptySlot, resolved: true },
        feet: { slot: 8, item: leatherBoots ? { ...emptySlot, kind: /** @type {const} */ ('resolved'), value: { id: 'minecraft:leather_boots', count: 1 } } : emptySlot, resolved: true }
      })
    }),
    controlInput: playerInput, motionIssuer: motionSamples.issuerPort,seat, validateControl: context => physicsContexts.validate(context).valid
  });

  /** @type {any[]} */ const sent = [];
  let frameRevision = 0;
  let correctionSeq = 10, teleportSeq = 1;
  /** @param {number} x @param {number} y @param {number} z @param {number} [yaw] @param {number} [pitch] */
  function teleport(x, y, z, yaw = 0, pitch = 0) {
    player.applyPosition({ sequence: ++correctionSeq, teleportId: ++teleportSeq, flags: 0, x, y, z, yaw, pitch }).complete();
  }
  /** @param {Record<string,number|undefined>} posChange @param {number} id */
  function setBlock(posChange, id) {
    world.changeBlocks([{ position: { x: posChange.x ?? 0, y: posChange.y ?? 0, z: posChange.z ?? 0 }, stateId: id }], ++seq);
  }
  /** @param {number} [scheduledMonoMs] */
  function captureTick(scheduledMonoMs) {
    const ctx = physicsContexts.beginFrame(50);
    try { return owner.tick(ctx, scheduledMonoMs); } finally { physicsContexts.finishFrame(ctx); }
  }
  function stepTick() {
    const result = captureTick();
    if (result.motionToken) {
      const sub = motionSamples.readPort.read(result.motionToken);
      if (sub) {
        for (const packet of sub.packets) {
          motionSamples.readPort.commit(result.motionToken, () => ({ status: 'accepted', backpressured: false }));
          sent.push(packet);
        }
      }
    }
    clock.advanceTo(clock.nowMonoMs() + 50);
    return result;
  }
  function settleGround() {
    stepTick();
    return stepTick();
  }

  return {
    clock, player, world, controls, contexts, playerInput, motionSamples, environment, owner, sent, teleport, setBlock, captureTick, stepTick, settleGround,
    /** @param {Partial<import('../src/contracts/kernel.js').ControlKeys>} keyInput @param {number} [durationMs] @param {import('../src/contracts/kernel.js').ControlView|null} [view] */
    withControl(keyInput, durationMs = 250, view = null) {
      const resources = /** @type {import('../src/contracts/kernel.js').ControlResource[]} */ ([]);
      if (!view || Object.values(keyInput).some(Boolean)) resources.push('motion');
      if (view) resources.push('view');
      const ctx = contexts.beginOperation({ botRef: 'A', permissions: resources }, durationMs + 50);
      const acq = controls.controlPort.acquire(resources, ctx);
      assert.equal(acq.status, 'granted');
      const keys = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...keyInput };
      assert.equal(controls.controlPort.apply(/** @type {any} */ (acq).lease, { keys, view, frameRevision: ++frameRevision, validUntilMonoMs: clock.nowMonoMs() + durationMs }, ctx).status, 'accepted');
      return (cancel = false) => {
        if (cancel) contexts.cancel(ctx.operationRef, 'cancelled');
        controls.controlPort.release(/** @type {any} */ (acq).lease, ctx);
        contexts.retire(ctx.operationRef);
      };
    },
    setBoots: (/** @type {boolean} */ value) => { leatherBoots = value; },
    close: () => {
      owner.dispose(); motionSamples.dispose(); playerInput.dispose(); controls.dispose();
      physicsContexts.dispose(); entities.dispose(); world.dispose(); player.dispose(); contexts.dispose();
    }
  };
}

test('上车校正先到且跨物理刻，乘坐确认后解除支撑内的临时低姿态，不能发出步行位移',t=>{
  const feet={x:8.5,y:63.65,z:8.5};
  /** @type {typeof feet|null|undefined} */let location=null;
  const f=fixture({seat:()=>location});t.after(f.close);
  f.teleport(feet.x,feet.y,feet.z);
  f.stepTick();
  assert.equal(f.player.snapshot().body.pose,3);
  const count=f.sent.length;
  location=undefined;
  assert.equal(f.stepTick().pose,3);
  location=feet;
  const tick=f.stepTick();
  assert.equal(tick.reason,'riding');assert.equal(tick.pose,0);
  const rider=f.player.snapshot();
  assert.equal(rider.position.position.y,feet.y);
  assert.equal(rider.body.pose,0);
  assert.ok(rider.body.eyePosition&&rider.body.eyePosition.y>65);
  assert.equal(f.sent.length,count);
  location=null;
  f.stepTick();
  assert.equal(f.player.snapshot().body.pose,3);
});

test('支撑查询缺失时不继承前帧支撑坐标，恢复后重新报告本帧接触', t=>{
  const f=fixture();t.after(f.close);
  f.teleport(8.5,64,8.5);
  assert.equal(f.settleGround().step?.onGround,true);
  const support={x:8,y:63,z:8};
  assert.deepEqual(f.owner.inspect().supportingBlockPos,support);
  const missing=t.mock.method(f.environment,'querySupport',()=>({status:'unknown',reason:'unloaded',value:null}));
  assert.equal(f.stepTick().step?.onGround,true);
  assert.equal(missing.mock.callCount(),1);
  assert.equal(f.owner.inspect().supportingBlockPos,null);
  missing.mock.restore();
  assert.equal(f.stepTick().step?.onGround,true);
  assert.deepEqual(f.owner.inspect().supportingBlockPos,support);
});

test('真实调度目标允许相邻帧的毫秒抖动，重复目标、过期槽及未到时独立步进均丢弃', t => {
  const f = fixture(); t.after(f.close);
  f.teleport(8.5, 64, 8.5);
  f.clock.advanceTo(78);
  assert.equal(f.captureTick(50).status, 'stepped');
  f.clock.advanceTo(102);
  assert.equal(f.captureTick(100).status, 'stepped');
  const revision = f.player.snapshot().position.revision;
  assert.equal(f.captureTick(100).reason, 'notDue');
  assert.equal(f.captureTick().reason, 'notDue');
  assert.equal(f.captureTick(150).reason, 'stale');
  f.clock.advanceTo(310);
  assert.equal(f.captureTick(150).reason, 'stale');
  assert.equal(f.player.snapshot().position.revision, revision);
  assert.equal(f.captureTick(310).status, 'stepped');
  f.clock.advanceTo(359); assert.equal(f.captureTick().reason, 'notDue');
  f.clock.advanceTo(360); assert.equal(f.captureTick().status, 'stepped');
});

test('静止实体两帧着地收敛后发送flying，随后17帧不发包并在第20帧发送位置提醒', t => {
  const f = fixture(); t.after(f.close);
  f.teleport(4.5, 64, 4.5);
  const tick1 = f.stepTick();
  assert.equal(tick1.status, 'stepped');
  assert.equal(tick1.step?.onGround, null);
  assert.equal(tick1.motionToken, null);
  assert.equal(f.sent.length, 0);

  const tick2 = f.stepTick();
  assert.equal(tick2.status, 'stepped');
  assert.equal(tick2.step?.onGround, true);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].name, 'flying');
  assert.equal(f.sent[0].params.onGround, true);

  for (let i = 0; i < 17; i++) {
    const idle = f.stepTick();
    assert.equal(idle.status, 'stepped');
    assert.equal(idle.motionToken, null);
  }
  assert.equal(f.sent.length, 1);
  const tick20 = f.stepTick();
  assert.equal(tick20.status, 'stepped');
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].name, 'position');
  assert.equal(f.motionSamples.inspect().positionReminder, 0);
});

test('行走、半砖自动迈步与潜行姿态切换，以及悬崖和未加载边界防掉落缩步', t => {
  const f = fixture({ columns: [[0, 0]] }); t.after(f.close);
  f.setBlock({ x: 8, y: 64, z: 10 }, stateId('smooth_stone_slab', { type: 'bottom', waterlogged: 'false' }));
  f.teleport(8.5, 64, 8.5, 0, 0); // yaw=0 朝向 +Z
  f.settleGround();

  const releaseWalk = f.withControl({ forward: true }, 250);
  for (let i = 0; i < 5; i++) f.stepTick();
  releaseWalk();
  const afterWalk = f.player.snapshot().position.position;
  assert.ok(/** @type {number} */ (afterWalk.z) > 9.0);

  // 继续走向 z=10 的半砖并自动抬步到 y=64.5
  const releaseSlab = f.withControl({ forward: true }, 250);
  for (let i = 0; i < 5; i++) f.stepTick();
  releaseSlab();
  assert.equal(f.player.snapshot().position.position.y, 64.5);

  // 实体挖空前方悬崖并切换潜行，验证姿态与悬崖防掉落缩步
  for (let x = 0; x < 16; x++) f.setBlock({ x, y: 63, z: 7 }, 0);
  f.teleport(8.5, 64, 6.65, 0, 0);
  f.settleGround();
  const releaseCliff = f.withControl({ forward: true, sneak: true }, 250);
  for (let i = 0; i < 5; i++) {
    const tick = f.stepTick();
    assert.equal(tick.status, 'stepped');
    assert.equal(tick.pose, 5);
    assert.equal(tick.sneaking, true);
  }
  releaseCliff();
  assert.equal(f.player.snapshot().position.position.y, 64);
  assert.ok(/** @type {number} */ (f.player.snapshot().position.position.z) <= 7.3);
  assert.ok(f.sent.some(p => p.name === 'entity_action' && p.params.actionId === 'start_sneaking'));

  // 临近未加载邻区 (0,1) 时安全跳过步进，不允许跨过未加载边界跌入未知区域
  f.teleport(8.5, 64, 15.65, 0, 0);
  const edgeTick = f.stepTick();
  assert.equal(edgeTick.status, 'skipped');
  assert.equal(edgeTick.reason, 'unloaded');
  assert.equal(f.player.snapshot().position.position.z, 15.65);
  assert.equal(f.player.snapshot().position.position.y, 64);
});

test('控制帧停止、取消、到期或等值替换后，旧包不能写入或由无输入帧重发视角', t => {
  for (const mode of ['release', 'cancel', 'expire', 'replace']) {
    const f = fixture(); t.after(f.close);
    f.teleport(8.5, 64, 8.5); f.settleGround(); f.sent.length = 0;
    const view = { yaw: 77, pitch: 15 };
    const release = f.withControl({ sneak: true }, 10, view);
    const tick = f.captureTick(), token = tick.motionToken;
    assert.equal(tick.inputFrame, f.playerInput.read());
    assert.deepEqual(f.motionSamples.readPort.read(token)?.packets.map(p => p.name), ['entity_action', 'look']);
    let releaseReplacement = () => {};
    if (mode === 'expire') f.clock.advanceTo(f.clock.nowMonoMs() + 10, { deferCallbacks: true });
    else {
      release(mode === 'cancel');
      if (mode === 'replace') releaseReplacement = f.withControl({ sneak: true }, 100, view);
    }
    assert.equal(f.motionSamples.readPort.read(token), null);
    assert.throws(() => f.motionSamples.readPort.commit(token, () => assert.fail('旧输入仍然到达写端。')), /失效/);
    assert.equal(f.motionSamples.inspect().uncertain, false);
    releaseReplacement(); release();
    f.clock.advanceTo(f.clock.nowMonoMs() + 50);
    const idle = f.stepTick();
    assert.equal(idle.inputFrame, null);
    assert.equal(idle.step?.position?.yaw, 0);
    assert.equal(f.motionSamples.inspect().lastSentSneaking, false);
    assert.equal(f.sent.length, 0);
  }
});

test('取消尚未写出的疾跑后，新所有者的前进键不能继承旧疾跑', t => {
  const f = fixture(); t.after(f.close);
  f.teleport(8.5, 64, 8.5); f.settleGround(); f.sent.length = 0;
  const release = f.withControl({ forward: true, sprint: true });
  const pending = f.captureTick();
  assert.equal(f.motionSamples.readPort.read(pending.motionToken)?.actions[0].params.actionId, 'start_sprinting');
  release(true);
  const walk = f.withControl({ forward: true });
  f.clock.advanceTo(f.clock.nowMonoMs() + 50);
  const walking = f.stepTick();
  assert.equal(walking.sprinting, false);
  assert.ok(walking.step?.movement && walking.step.movement.z > 0);
  assert.equal(f.sent.some(p => p.name === 'entity_action'), false);
  walk();
});

test('潜行已写而转向仍在队列时取消，只发松键并保留已取得的收据', t => {
  const f = fixture(); t.after(f.close);
  f.teleport(8.5, 64, 8.5); f.settleGround(); f.sent.length = 0;
  const release = f.withControl({ sneak: true }, 250, { yaw: 90, pitch: -10 });
  const tick = f.captureTick();
  assert.equal(f.motionSamples.readPort.read(tick.motionToken)?.actions[0].params.actionId, 'start_sneaking');
  f.motionSamples.readPort.commit(tick.motionToken, () => ({ status: 'accepted', backpressured: true }));
  release(true);
  assert.equal(f.motionSamples.readPort.read(tick.motionToken), null);
  assert.equal(f.motionSamples.inspect().lastSentSneaking, true);
  assert.equal(f.motionSamples.inspect().lastSent?.yaw, 0);
  f.clock.advanceTo(f.clock.nowMonoMs() + 50);
  assert.equal(f.stepTick().inputFrame, null);
  assert.deepEqual(f.sent.map(p => p.params.actionId), ['stop_sneaking']);
  assert.equal(f.motionSamples.inspect().lastSentSneaking, false);
});

test('开始潜行或疾跑后邻列卸载，仍发送松键且不发布未经计算的位置', t => {
  for (const action of ['sneaking', 'sprinting']) {
    const f = fixture({ columns: [[0, 0], [0, 1]] }); t.after(f.close);
    f.teleport(8.5, 64, 15.65); f.settleGround();
    const release = f.withControl(action === 'sneaking' ? { sneak: true } : { forward: true, sprint: true });
    f.stepTick();
    assert.ok(f.sent.some(p => p.params.actionId === 'start_' + action));
    release(); f.world.unloadColumn(0, 1, 10); f.sent.length = 0;
    const prior = f.player.snapshot().position;
    const idle = f.stepTick();
    assert.equal(idle.reason, 'unloaded'); assert.equal(idle.step, null); assert.equal(idle.inputFrame, null);
    assert.deepEqual(f.sent.map(p => p.params.actionId), ['stop_' + action]);
    assert.deepEqual(f.player.snapshot().position.position, prior.position);
    assert.deepEqual(f.player.snapshot().position.velocity, prior.velocity);
    f.stepTick(); assert.equal(f.sent.length, 1);
  }
});

test('邻列未加载时纯转向沿用上次实际发送的着地位，不推进位置、惯性或位置提醒', t => {
  for (const grounded of [false, true]) {
    const f = fixture({ columns: [[0, 0], [0, 1]] }); t.after(f.close);
    f.teleport(8.5, 64, 15.65);
    if (grounded) f.settleGround();
    f.world.unloadColumn(0, 1, 10); f.sent.length = 0;
    const before = f.player.snapshot().position, reminder = f.motionSamples.inspect().positionReminder;
    const release = f.withControl({}, 250, { yaw: 70, pitch: -15 });
    const tick = f.stepTick();
    assert.equal(tick.status, 'oriented'); assert.equal(tick.step, null);
    assert.equal(tick.inputFrame, f.playerInput.read());
    assert.deepEqual(f.sent, [{ name: 'look', params: { yaw: 70, pitch: -15, onGround: grounded } }]);
    const after = f.player.snapshot().position;
    assert.deepEqual(after.position, { ...before.position, yaw: 70, pitch: -15 });
    assert.deepEqual(after.velocity, before.velocity);
    assert.equal(f.motionSamples.inspect().positionReminder, reminder);
    release();
    assert.equal(f.stepTick().status, 'skipped');
    const walking = f.withControl({ forward: true, sneak: true }, 250);
    const turning = f.withControl({}, 250, { yaw: 90, pitch: 0 });
    const combined = f.stepTick();
    assert.equal(combined.status, 'oriented'); assert.equal(combined.step, null);
    assert.equal(combined.inputFrame?.keys.sneak, true); assert.equal(combined.sneaking, false);
    assert.equal(f.player.snapshot().body.pose, 0);
    assert.deepEqual(f.sent[1], { name: 'look', params: { yaw: 90, pitch: 0, onGround: grounded } });
    assert.deepEqual(f.player.snapshot().position.position, { ...before.position, yaw: 90, pitch: 0 });
    assert.deepEqual(f.player.snapshot().position.velocity, before.velocity);
    turning();
    assert.equal(f.stepTick().reason, 'unloaded'); assert.equal(f.sent.length, 2);
    walking();
  }
});

test('疾跑签发entity_action并提升移速，释放按键停止疾跑', t => {
  const f = fixture(); t.after(f.close);
  f.teleport(8.5, 64, 2.5, 0, 0);
  f.settleGround();
  const releaseWalk = f.withControl({ forward: true }, 250);
  for (let i = 0; i < 4; i++) f.stepTick();
  releaseWalk();
  const walkDz = /** @type {number} */ (f.player.snapshot().position.position.z) - 2.5;

  f.teleport(8.5, 64, 2.5, 0, 0);
  f.settleGround();
  f.sent.length = 0;
  const releaseSprint = f.withControl({ forward: true, sprint: true }, 250);
  for (let i = 0; i < 4; i++) {
    const res = f.stepTick();
    assert.equal(res.sprinting, true);
  }
  releaseSprint();
  const sprintDz = /** @type {number} */ (f.player.snapshot().position.position.z) - 2.5;
  assert.ok(sprintDz > walkDz);
  assert.ok(f.sent.some(p => p.name === 'entity_action' && p.params.actionId === 'start_sprinting'));

  f.stepTick(); // 下一帧释放forward触发stop_sprinting
  assert.equal(f.owner.inspect().sprinting, false);
  assert.ok(f.sent.some(p => p.name === 'entity_action' && p.params.actionId === 'stop_sprinting'));
});

test('跳跃起跳峰值落地、10帧冷却、史莱姆弹跳与潜行抑制、服务器校正重置', t => {
  const f = fixture(); t.after(f.close);
  f.teleport(8.5, 64, 8.5, 0, 0);
  f.settleGround();

  const releaseJump = f.withControl({ jump: true }, 100);
  const first = f.stepTick();
  assert.equal(first.jumped, true);
  releaseJump();

  let peakY = 64, landed = false;
  for (let i = 0; i < 20; i++) {
    const res = f.stepTick();
    peakY = Math.max(peakY, /** @type {number} */ (res.step?.position?.y ?? 64));
    if (res.step?.onGround) { landed = true; break; }
  }
  assert.ok(peakY > 65.1 && peakY < 65.35);
  assert.equal(landed, true);
  assert.equal(f.player.snapshot().position.position.y, 64);

  // 史莱姆方块在无潜行时弹起，潜行抑制弹跳
  f.setBlock({ x: 5, y: 63, z: 5 }, stateId('slime_block'));
  f.teleport(5.5, 66, 5.5, 0, 0);
  f.stepTick();
  let maxSlimeVy = 0;
  for (let i = 0; i < 15; i++) {
    f.stepTick();
    maxSlimeVy = Math.max(maxSlimeVy, f.player.snapshot().position.velocity.y ?? 0);
  }
  assert.ok(maxSlimeVy > 0.1);

  f.teleport(5.5, 66, 5.5, 0, 0);
  f.stepTick();
  let bounceWithSneak = false;
  for (let i = 0; i < 15; i++) {
    const releaseSneakSlime = f.withControl({ sneak: true }, 250);
    f.stepTick();
    releaseSneakSlime();
    if ((f.player.snapshot().position.velocity.y ?? 0) > 0.01) bounceWithSneak = true;
  }
  assert.equal(bounceWithSneak, false);

  // 服务器校正重置内部状态并恢复控制步进
  f.teleport(10.5, 64, 10.5, 90, 0);
  const postTp = f.stepTick();
  assert.equal(postTp.status, 'stepped');
  assert.equal(f.owner.inspect().fallDistance, 0);
  assert.equal(f.owner.inspect().noJumpDelay, 0);
});

test('受限顶空姿态降级、蜘蛛网减速、蜂蜜块滑墙、细雪穿靴站立与水体上浮', t => {
  const f = fixture(); t.after(f.close);

  // 1.5m 与 0.6m 顶空自动适配到潜行(5)与俯卧(3)姿态
  f.setBlock({ x: 8, y: 65, z: 8 }, stateId('smooth_stone_slab', { type: 'top', waterlogged: 'false' }));
  f.teleport(8.5, 64, 8.5, 0, 0);
  assert.equal(f.settleGround().pose, 5);

  f.setBlock({ x: 8, y: 65, z: 8 }, stateId('stone'));
  assert.equal(f.stepTick().pose, 3);
  f.setBlock({ x: 8, y: 65, z: 8 }, 0);

  // 蜘蛛网减速
  f.teleport(8.5, 64, 8.5, 0, 0);
  f.settleGround();
  const relFree = f.withControl({ forward: true }, 250);
  for (let i = 0; i < 3; i++) f.stepTick();
  relFree();
  const freeDz = /** @type {number} */ (f.player.snapshot().position.position.z) - 8.5;

  f.setBlock({ x: 4, y: 64, z: 4 }, stateId('cobweb'));
  f.teleport(4.5, 64, 4.5, 0, 0);
  f.settleGround();
  const relWeb = f.withControl({ forward: true }, 250);
  for (let i = 0; i < 3; i++) f.stepTick();
  relWeb();
  const webDz = /** @type {number} */ (f.player.snapshot().position.position.z) - 4.5;
  assert.ok(webDz > 0 && webDz < freeDz * 0.5);

  // 蜂蜜块侧滑限速与清零摔落距离
  const honeyId = stateId('honey_block');
  for (let y = 64; y <= 67; y++) f.setBlock({ x: 2, y, z: 2 }, honeyId);
  f.teleport(3.3, 68, 2.5, 90, 0); // yaw=90 朝向 -X 贴紧 x=2 蜂蜜墙面
  let honeyClamped = false;
  for (let i = 0; i < 10; i++) {
    const relWall = f.withControl({ forward: true }, 250);
    f.stepTick();
    relWall();
    const snapWall = f.player.snapshot().position;
    const vy = snapWall.velocity.y ?? 0;
    const py = snapWall.position.y;
    if (i >= 3 && f.owner.inspect().fallDistance === 0 && vy >= -0.05 && typeof py === 'number' && py > 64.5) {
      honeyClamped = true;
    }
  }
  assert.equal(honeyClamped, true);

  // 细雪穿皮革靴可站立，脱靴后下沉
  f.setBlock({ x: 6, y: 63, z: 6 }, 0);
  f.setBlock({ x: 6, y: 64, z: 6 }, stateId('powder_snow'));
  f.setBoots(true);
  f.teleport(6.5, 65, 6.5, 0, 0);
  const snowWithBoots = f.settleGround();
  assert.equal(snowWithBoots.step?.onGround, true);
  assert.equal(f.player.snapshot().position.position.y, 65);

  f.setBoots(false);
  for (let i = 0; i < 4; i++) f.stepTick();
  assert.ok(/** @type {number} */ (f.player.snapshot().position.position.y) < 64.95);

  // 水体中按跳跃向上游动
  const waterId = stateId('water', { level: '0' });
  for (let x = 11; x <= 13; x++) for (let z = 11; z <= 13; z++) for (let y = 64; y <= 65; y++) {
    f.setBlock({ x, y, z }, waterId);
  }
  f.teleport(12.5, 64.2, 12.5, 0, 0);
  f.stepTick();
  const relSwim = f.withControl({ jump: true }, 250);
  for (let i = 0; i < 4; i++) f.stepTick();
  relSwim();
  assert.ok(/** @type {number} */ (f.player.snapshot().position.position.y) > 64.25);
});
