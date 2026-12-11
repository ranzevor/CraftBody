import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { playerLogin } from './helpers/playerIdentity.js';
import { FakeClock } from './helpers/fakeClock.js';

function fixture() {
  const clock = new FakeClock(), input = playerLogin({ scope: { sessionRef: 'motion', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 } });
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */let session = { sessionRef: 'motion', epoch: 1, dimensionEpoch: 1,
    executionGeneration: 1, state: 'ready', gameVersion: '1.21.1', dimensionRef: 'craftbody:world', isolated: false };
  const player = createPlayerEntity({ identityInput: input, clock, isCurrent: () => true, onPositionInvalidation: () => true, onDeath: () => true });
  player.applyAbilities({ sequence: 2, flags: 0, flyingSpeed: Math.fround(.05), walkingSpeed: Math.fround(.1) });
  player.applyHealth({ sequence: 3, health: 20, food: 20, saturation: 5 });
  player.applyPosition({ sequence: 4, teleportId: 1, flags: 0, x: 0, y: 64, z: 0, yaw: 0, pitch: 0 }).complete();
  const contexts = createPhysicsContexts({ clock, getSession: () => session, getEntityScope: () => player.binding });
  const samples = createPlayerMotionSamples({ clock, getSession: () => session, getPlayer: player.snapshot, validateRead: contexts.validate });
  let ticks = 0;
  /** @param {Partial<import('../src/contracts/player-motion.js').MotionPosition>} [change] @param {boolean|null} [ground] @param {import('../src/contracts/player-motion.js').MotionStateInput} [stateInput] */
  function tick(change = {}, ground = false, stateInput = undefined) {
    clock.advanceTo(ticks++ * 50);
    const context = contexts.beginFrame(50);
    assert.ok(samples.issuerPort.observe(context));
    const previous = player.snapshot().position.position;
    player.physicalPort.update({ position: { ...previous, ...change }, velocity: { x: 0, y: 0, z: 0 } });
    const sample = samples.issuerPort.capture(context, ground, stateInput, () => true);
    contexts.finishFrame(context);
    return sample;
  }
  return { clock, player, contexts, samples, tick,
    /** @param {Partial<typeof session>} change */change: change => { session = { ...session, ...change }; },
    close: () => { samples.dispose(); contexts.dispose(); player.dispose(); assert.equal(clock.pendingCount, 0); } };
}

/** @param {ReturnType<typeof fixture>} f @param {object|null} token */
function accepted(f, token) {
  assert.ok(token);
  return f.samples.readPort.commit(token, () => ({ status: 'accepted', backpressured: false }));
}

test('移动样本以实际写入推进lastSent，prediction与服务器校正分别保留', t => {
  const f = fixture(); t.after(f.close);
  const token = f.tick({ x: .1 }, true);
  const request = f.samples.readPort.read(token);
  assert.deepEqual(request?.packet, { name: 'position', params: { x: .1, y: 64, z: 0, onGround: true } });
  assert.equal(f.samples.inspect().prediction?.x, .1);
  assert.equal(f.samples.inspect().lastSent?.x, 0);
  assert.equal(f.samples.inspect().lastServerCorrection?.x, 0);
  assert.deepEqual(accepted(f, token), { status: 'accepted', backpressured: false });
  assert.equal(f.samples.inspect().lastSent?.x, .1);
  assert.equal(f.samples.inspect().lastServerCorrection?.x, 0);
  assert.equal(f.samples.readPort.read(token), null);
  assert.throws(() => accepted(f, token), /失效/);
});

test('位移阈值、视角和着地变化选择原生四种移动包', t => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.tick({ x: .0001 }), null);
  let token = f.tick({ yaw: 12 });
  assert.deepEqual(f.samples.readPort.read(token)?.packet, { name: 'look', params: { yaw: 12, pitch: 0, onGround: false } });
  accepted(f, token);
  assert.equal(f.samples.inspect().lastSent?.x, 0);
  token = f.tick({}, true);
  assert.deepEqual(f.samples.readPort.read(token)?.packet, { name: 'flying', params: { onGround: true } });
  accepted(f, token);
  token = f.tick({ x: .01, yaw: 25 }, true);
  assert.deepEqual(f.samples.readPort.read(token)?.packet, { name: 'position_look', params: { x: .01, y: 64, z: 0, yaw: 25, pitch: 0, onGround: true } });
  accepted(f, token);
});

test('静止时每20个物理帧提醒位置，签发未写出的包不清空提醒', t => {
  const f = fixture(); t.after(f.close);
  for (let index = 0; index < 19; index++) assert.equal(f.tick(), null);
  const token = f.tick();
  assert.equal(f.samples.readPort.read(token)?.packet?.name, 'position');
  assert.equal(f.samples.inspect().positionReminder, 20);
  accepted(f, token);
  assert.equal(f.samples.inspect().positionReminder, 0);
});

test('样本独立于已经结束的读取帧，仍受自身期限与当前物理修订限制', t => {
  const f = fixture(); t.after(f.close);
  const first = f.tick({ x: 1 });
  assert.ok(f.samples.readPort.read(first));
  assert.equal(f.samples.readPort.read({ ...first }), null);
  f.clock.advanceTo(50, { deferCallbacks: true });
  assert.equal(f.samples.readPort.read(first), null);
  const second = f.tick({ x: 2 });
  assert.ok(f.samples.readPort.read(second));
  f.player.physicalPort.update({ position: { x: 3, y: 64, z: 0, yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 } });
  assert.equal(f.samples.readPort.read(second), null);
});

test('新预测、执行代次、关闭和服务器校正使旧样本失效', t => {
  const f = fixture(); t.after(f.close);
  const first = f.tick({ x: 1 }), old = f.samples.readPort.read(first);
  const second = f.tick({ x: 2 });
  assert.equal(old?.signal.aborted, true); assert.equal(f.samples.readPort.read(first), null);
  f.change({ executionGeneration: 2 });
  assert.equal(f.samples.readPort.read(second), null);
  f.player.applyPosition({ sequence: 5, teleportId: 2, flags: 0, x: 9, y: 64, z: 0, yaw: 20, pitch: 0 }).complete();
  const third = f.tick({ x: 10 });
  assert.equal(f.samples.inspect().lastServerCorrection?.x, 9);
  assert.equal(f.samples.inspect().lastSent?.x, 9);
  assert.ok(f.samples.readPort.read(third));
  f.samples.dispose(); assert.equal(f.samples.readPort.read(third), null);
});

test('实际写端失败后保留未知发送，阻止继续签发直到新的校正基准', t => {
  const f = fixture(); t.after(f.close);
  const token = f.tick({ x: 1 });
  assert.throws(() => f.samples.readPort.commit(token, () => { throw new Error('synthetic write failure'); }), /synthetic write failure/);
  assert.equal(f.samples.inspect().uncertain, true); assert.equal(f.samples.inspect().lastSent?.x, 0);
  assert.equal(f.tick({ x: 2 }), null);
  f.player.applyPosition({ sequence: 5, teleportId: 2, flags: 0, x: 3, y: 64, z: 0, yaw: 0, pitch: 0 }).complete();
  accepted(f, f.tick({ x: 4 })); assert.equal(f.samples.inspect().uncertain, false);
});

test('异步写端不能伪装成实际收据，普通动作上下文不能签发样本', t => {
  const f = fixture(); t.after(f.close);
  const token = f.tick({ x: 1 });
  assert.throws(() => f.samples.readPort.commit(token, /** @type {any} */(() => ({ then() {}, status: 'accepted', backpressured: false }))), /同步/);
  assert.equal(f.samples.inspect().uncertain, true);
  assert.equal(f.samples.issuerPort.observe(/** @type {any} */({})), null);
  assert.equal(f.samples.issuerPort.capture(/** @type {any} */({}), false, undefined, () => true), null);
});

test('疾跑与潜行变化签发entity_action，逐包提交与部分中断不设uncertain且保留实体切换语义', t => {
  const f = fixture(); t.after(f.close);
  const entityId = f.player.snapshot().identity.entityId;
  const first = f.tick({ x: 0.2 }, true, { sprinting: true, sneaking: false });
  const sub1 = f.samples.readPort.read(first);
  assert.ok(sub1);
  assert.deepEqual(sub1.actions, [{ name: 'entity_action', params: { entityId, actionId: 'start_sprinting', jumpBoost: 0 } }]);
  assert.equal(sub1.packet?.name, 'position');
  assert.equal(sub1.packets.length, 2);
  accepted(f, first);
  assert.equal(f.samples.inspect().lastSentSprinting, true);
  assert.equal(f.samples.inspect().lastSent?.x, 0);
  assert.ok(f.samples.readPort.read(first));
  accepted(f, first);
  assert.equal(f.samples.inspect().lastSent?.x, 0.2);
  assert.equal(f.samples.readPort.read(first), null);

  // 同实体服务器传送保留已发送的疾跑/潜行状态，不重发start_sprinting
  f.player.applyPosition({ sequence: 5, teleportId: 2, flags: 0, x: 5, y: 64, z: 0, yaw: 0, pitch: 0 }).complete();
  const afterTp = f.tick({ x: 5.1 }, true, { sprinting: true, sneaking: false });
  const subTp = f.samples.readPort.read(afterTp);
  assert.ok(subTp);
  assert.equal(subTp.actions.length, 0);
  assert.equal(subTp.packets.length, 1);
  accepted(f, afterTp);

  // 第一个包写入后样本失效，剩余包提交抛出失效而不进入uncertain
  const partial = f.tick({ x: 5.3 }, true, { sprinting: false, sneaking: true });
  assert.ok(partial);
  assert.equal(f.samples.readPort.read(partial)?.packets.length, 3);
  accepted(f, partial);
  assert.equal(f.samples.inspect().lastSentSprinting, false);
  assert.equal(f.samples.inspect().lastSentSneaking, false);
  assert.equal(f.samples.inspect().lastSent?.x, 5.1);
  f.clock.advanceTo(f.clock.nowMonoMs() + 50, { deferCallbacks: true });
  assert.throws(() => accepted(f, partial), /失效/);
  assert.equal(f.samples.inspect().uncertain, false);

  // 无运动仅潜行变化也能单独触发entity_action
  f.player.applyPosition({ sequence: 6, teleportId: 3, flags: 0, x: 5.1, y: 64, z: 0, yaw: 0, pitch: 0 }).complete();
  const sneakOnly = f.tick({}, false, { sprinting: false, sneaking: true });
  const subSneak = f.samples.readPort.read(sneakOnly);
  assert.ok(subSneak);
  assert.deepEqual(subSneak.actions, [{ name: 'entity_action', params: { entityId, actionId: 'start_sneaking', jumpBoost: 0 } }]);
  assert.equal(subSneak.packet, null);
  accepted(f, sneakOnly);
  assert.equal(f.samples.inspect().lastSentSneaking, true);
});
