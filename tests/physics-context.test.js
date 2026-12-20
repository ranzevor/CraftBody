import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { runClientFrame } from '../src/bootstrap/runtimeTick.js';
import { MinecraftDomainError } from '../src/adapters/minecraft/minecraftDomain.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createSendGuard } from '../src/sessions/sendGuard.js';
import { FakeClock } from './helpers/fakeClock.js';

function fixture() {
  const clock = new FakeClock();
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  let session = { sessionRef: 'physics', epoch: 1, dimensionEpoch: 1, executionGeneration: 1, state: 'ready',
    gameVersion: '1.21.1', dimensionRef: 'minecraft:overworld', isolated: false };
  let entity = { sessionRef: 'physics', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 };
  /** @type {(()=>void)|null} */let onEntityRead = null;
  const physics = createPhysicsContexts({ clock, getSession: () => session, getEntityScope: () => { onEntityRead?.(); return entity; } });
  const actions = createContextFactory({ sessionRef: 'physics', botRef: 'A', clock, getSnapshot: () => session, permissions: ['observe'],
    cleanupTimeoutMs: 100, advanceExecution: () => {}, settleExecution: async () => true, isolate: () => {} });
  const world = createChunkWorld({ binding: { sessionRef: 'physics', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, worldRevision: 1 },
    dimension: { sessionEpoch: 1, configurationEpoch: 1, dimensionRef: 'minecraft:overworld', dimensionTypeRef: 'minecraft:overworld',
      dimensionTypeId: 0, minY: -64, worldHeight: 384, logicalHeight: 384 }, biomeRefs: ['minecraft:plains'], blockStateCount: 26684, clock,
    isCurrent: binding => binding.epoch === session.epoch && binding.dimensionEpoch === session.dimensionEpoch && binding.configurationEpoch === entity.configurationEpoch,
    validateRead: context => actions.validate(context).valid || physics.validate(context).valid });
  return { clock, physics, actions, world,
    /** @param {Partial<typeof session>} change */session: change => { session = { ...session, ...change }; },
    /** @param {Partial<typeof entity>} change */entity: change => { entity = { ...entity, ...change }; },
    /** @param {(()=>void)|null} hook */onEntityRead: hook => { onEntityRead = hook; },
    close: () => { physics.dispose(); actions.dispose(); world.dispose(); assert.equal(clock.pendingCount, 0); }
  };
}

test('私有物理读取资格可读取同一世界，复制对象和普通发送均拒绝', t => {
  const f = fixture(); t.after(f.close);
  const context = f.physics.beginFrame(50);
  assert.equal(f.world.readPort.readDimension(context).value?.dimensionRef, 'minecraft:overworld');
  assert.equal(f.world.readPort.readBlock({ x: 0, y: 64, z: 0 }, context).reason, 'unloaded');
  assert.equal(f.world.readPort.readDimension({ ...context }).reason, 'stale');
  assert.equal(f.actions.validate(context).valid, false);
  let writes = 0;
  const guard = createSendGuard({ clock: f.clock, sessionRef: 'physics', validateContext: f.actions.validate,
    validateLease: () => ({ valid: true }), validateEffect: () => ({ valid: true }), checkMovement: () => ({ valid: true }),
    validateClaim: () => ({ valid: true }), writer: () => { writes++; }, onUncertainEffect: () => { writes++; } });
  assert.throws(() => guard.issuerPort.issueIntent({ kind: 'motion', targetRef: null, expectedRevision: null }, /** @type {any} */(context)), /上下文无效/);
  assert.equal(writes, 0); assert.equal(f.physics.finishFrame(context), true); assert.equal(f.physics.finishFrame(context), false);
  assert.equal(f.physics.validate(context).valid, false); assert.equal(context.signal.aborted, true);
});

test('范围读取回调内撤销或改变执行代次不能返回旧帧有效', t => {
  for (const invalidate of [true, false]) {
    const f = fixture(); t.after(f.close);
    const context = f.physics.beginFrame(50);
    f.onEntityRead(() => {
      f.onEntityRead(null);
      if (invalidate) f.physics.invalidate(); else f.session({ executionGeneration: 2 });
    });
    assert.equal(f.physics.validate(context).valid, false);
    f.physics.finishFrame(context); assert.equal(f.clock.pendingCount, 0);
  }
});

test('签发覆盖源读取重入，只有一个帧和一个可释放计时器', t => {
  const f = fixture(); t.after(f.close);
  f.onEntityRead(() => { f.onEntityRead(null); assert.throws(() => f.physics.beginFrame(50), /不能重入/); });
  const context = f.physics.beginFrame(50);
  assert.equal(f.physics.validate(context).valid, true); assert.equal(f.clock.pendingCount, 1);
  f.physics.finishFrame(context); assert.equal(f.clock.pendingCount, 0);
});

test('只有当前签发帧能给出到期原因，伪造、主动结束与撤销均不可用', t => {
  const f = fixture(); t.after(f.close);
  const frame = f.physics.beginFrame(50);
  f.clock.advanceTo(50, {deferCallbacks:true});
  assert.deepEqual(f.physics.validate(frame), {valid:false,reason:'physicsFrameExpired'});
  assert.deepEqual(f.physics.validate({...frame}), {valid:false,reason:'unissuedPhysicsContext'});
  assert.throws(() => f.physics.tryBeginFrame(50), /不能重入/);
  f.physics.invalidate();
  assert.deepEqual(f.physics.validate(frame), {valid:false,reason:'unissuedPhysicsContext'});
  assert.equal(f.clock.pendingCount, 0);
  assert.throws(() => f.physics.tryBeginFrame(51), /50毫秒/);
});

test('物理帧签发和复核的时钟异常不能被后续到期覆盖', t => {
  for (const invalid of [NaN, Infinity, -1, 2]) {
    const f = fixture(); t.after(f.close);
    f.clock.advanceTo(3);
    let reads = 0;
    f.onEntityRead(() => { if (++reads === 2) f.clock.time = invalid; });
    assert.throws(() => f.physics.tryBeginFrame(50), /签发期间/);
    assert.equal(f.clock.pendingCount, 0);
    f.clock.time = 3;
    const frame = f.physics.beginFrame(50);
    f.clock.time = invalid;
    assert.deepEqual(f.physics.validate(frame), {valid:false,reason:'invalidPhysicsClock'});
    f.clock.time = 53;
    assert.deepEqual(f.physics.validate(frame), {valid:false,reason:'invalidPhysicsClock'});
    assert.equal(f.physics.finishFrame(frame), true);
  }
});

test('读取时钟期间撤销的帧不再访问实体，也不能归类为普通过期', t => {
  const f = fixture(); t.after(f.close);
  const frame = f.physics.beginFrame(50);
  f.onEntityRead(() => assert.fail('撤销后仍访问实体'));
  f.clock.nowMonoMs = () => {f.physics.invalidate();return 50;};
  assert.deepEqual(f.physics.validate(frame), {valid:false,reason:'unissuedPhysicsContext'});
  assert.equal(f.clock.pendingCount, 0);
});

test('到期只处理实体读取的领域错误，边界、玩家、伪造错误和释放器异常保持失败', t => {
  for (const point of ['border','player','fake','release','issueRelease']) {
    const f = fixture(); t.after(f.close);
    const failure = point==='fake' ? Object.assign(new Error('实体节拍读取资格已失效。'),{code:'staleEntityTick'}) :
      new MinecraftDomainError('staleEntityTick','实体读取失败');
    const releaseFailure = new Error('帧计时器释放失败');
    const expire = () => f.clock.advanceTo(50, {deferCallbacks:true});
    if (point==='release'||point==='issueRelease') {
      const schedule = f.clock.scheduleAt.bind(f.clock);
      f.clock.scheduleAt = (deadline, callback) => {
        const release = schedule(deadline,callback);
        if (point==='issueRelease') expire();
        return () => {release();throw releaseFailure;};
      };
    }
    const domain = {
      worldPort:{tickBorder(){if(point==='border'){expire();throw failure;}}},
      entityPort:{tickClient(){if(point!=='player'){expire();throw failure;}}}
    };
    const expected = point==='release'||point==='issueRelease' ? releaseFailure : failure;
    assert.throws(() => runClientFrame(f.physics,domain,() => {expire();throw failure;}), error => error===expected);
    assert.equal(f.clock.pendingCount, 0);
  }
});

test('动作取消后后台读取继续，当帧期限和显式关闭撤销读取', t => {
  const f = fixture(); t.after(f.close);
  const action = f.actions.beginOperation({ botRef: 'A', permissions: ['observe'] }, 100);
  const context = f.physics.beginFrame(50);
  assert.equal(f.world.readPort.readDimension(action).value?.dimensionRef, 'minecraft:overworld');
  f.actions.cancel(action.operationRef, 'cancelled');
  assert.equal(f.world.readPort.readDimension(action).reason, 'stale');
  assert.equal(f.physics.validate(context).valid, true);
  f.clock.advanceTo(50, { deferCallbacks: true });
  assert.equal(f.physics.validate(context).valid, false); assert.equal(f.world.readPort.readDimension(context).reason, 'stale');
  f.physics.finishFrame(context);
  const next = f.physics.beginFrame(50); f.physics.dispose();
  assert.equal(next.signal.aborted, true); assert.throws(() => f.physics.beginFrame(50));
});

for (const change of ['connection', 'configuration', 'dimension', 'entity', 'execution', 'isolated']) test('当前物理读取范围撤销 ' + change, t => {
  const f = fixture(); t.after(f.close);
  const context = f.physics.beginFrame(50);
  if (change === 'connection') f.session({ epoch: 2 });
  if (change === 'configuration') f.entity({ configurationEpoch: 2 });
  if (change === 'dimension') f.session({ dimensionEpoch: 2 });
  if (change === 'entity') f.entity({ entityRevision: 2 });
  if (change === 'execution') f.session({ executionGeneration: 2 });
  if (change === 'isolated') f.session({ isolated: true });
  assert.equal(f.physics.validate(context).valid, false);
  assert.equal(f.world.readPort.readDimension(context).reason, 'stale');
});
