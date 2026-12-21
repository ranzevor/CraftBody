import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createOrderedPacketSender, readOrderedWriteAttempt } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { playerLogin } from './helpers/playerIdentity.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @param {()=>object|null} [getPassenger] */
function fixture(getPassenger) {
  const clock = new FakeClock(), input = playerLogin({ scope: { sessionRef: 'motion', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 } });
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */let session = { sessionRef: 'motion', epoch: 1, dimensionEpoch: 1,
    executionGeneration: 1, state: 'ready', gameVersion: '1.21.1', dimensionRef: 'craftbody:world', isolated: false };
  const player = createPlayerEntity({ identityInput: input, clock, isCurrent: () => true, onPositionInvalidation: () => true, onDeath: () => true });
  player.applyAbilities({ sequence: 2, flags: 0, flyingSpeed: Math.fround(.05), walkingSpeed: Math.fround(.1) });
  player.applyHealth({ sequence: 3, health: 20, food: 20, saturation: 5 });
  player.applyPosition({ sequence: 4, teleportId: 1, flags: 0, x: 0, y: 64, z: 0, yaw: 0, pitch: 0 }).complete();
  const contexts = createPhysicsContexts({ clock, getSession: () => session, getEntityScope: () => player.binding });
  const samples = createPlayerMotionSamples({ clock, getSession: () => session, getPlayer: player.snapshot, getPassenger, readWriteAttempt: readOrderedWriteAttempt, validateRead: contexts.validate });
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

test('马匹跳跃在同一驾驶样本中按协议发送起跳与释放动作，逐包收据保持线序', t => {
  const f=fixture();t.after(f.close);
  const context=f.contexts.beginFrame(50),entityId=f.player.snapshot().identity.entityId;
  try{
    assert.ok(f.samples.issuerPort.observe(context));
    const before=f.player.snapshot().position.position;
    f.player.physicalPort.update({position:{...before,x:2,y:64,z:0,yaw:0,pitch:0},velocity:{x:0,y:0,z:0}});
    /** @type {import('../src/contracts/player-motion.js').HorseMotionStep} */
    const step={x:2,y:64,z:1,yaw:0,pitch:0,forward:1,jumpPower:100};
    const token=f.samples.issuerPort.captureHorse(context,step,()=>true,context.deadlineMonoMs);
    const submission=f.samples.readPort.read(token);
    assert.ok(submission);
    assert.deepEqual(submission.packets.slice(0,2),[
      {name:'entity_action',params:{entityId,actionId:'start_riding_jump',jumpBoost:100}},
      {name:'entity_action',params:{entityId,actionId:'stop_riding_jump',jumpBoost:0}}
    ]);
    assert.deepEqual(submission.packets.slice(2).map(packet=>packet.name),['look','steer_vehicle','vehicle_move']);
    assert.equal(submission.packets.length,5);
    for(let index=0;index<5;index++)accepted(f,token);
    assert.equal(f.samples.readPort.read(token),null);
  }finally{f.contexts.finishFrame(context);}
});

/** @typedef {import('../src/contracts/player-motion.js').BoatMotionStep} BoatStep */
/** @type {BoatStep} */
const boat = { x: 2.25, y: 63.75, z: 4.5, yaw: -45, pitch: 0, leftPaddle: true, rightPaddle: true, forward: 1, turn: 0, nextForward: 1, nextTurn: 0 };

/** @param {ReturnType<typeof fixture>} f @param {()=>boolean} [current] @param {BoatStep} [step] @param {number} [until] */
function drive(f, current = () => true, step = boat, until = undefined) {
  const context = f.contexts.beginFrame(50);
  try {
    const issuer = f.samples.issuerPort;
    assert.ok(issuer.observe(context));
    f.player.physicalPort.update({ position: { x: 2, y: 64, z: 4, yaw: -30, pitch: 10 }, velocity: { x: 0, y: 0, z: 0 } });
    const token = issuer.captureBoat(context, step, current, until);
    if (token) assert.equal(issuer.captureBoat(context, step, current, until), null);
    return token;
  } finally { f.contexts.finishFrame(context); }
}

test('地面移动及视角在本人乘坐关系换代时失效，相同乘客回包保留原帧', t => {
  for (const changed of [false, true]) {
    let passenger = { sequence: 1 };
    const f = fixture(() => passenger); t.after(f.close);
    const token = f.tick(changed ? { x: 0.25, yaw: 5 } : { yaw: 5 });
    assert.ok(token);
    const submission = f.samples.readPort.read(token);
    assert.ok(submission);
    if (changed) passenger = { sequence: 3 };
    assert.equal(f.samples.readPort.read(token), changed ? null : submission);
    if (changed) {
      assert.equal(f.samples.inspect().pending, false);
      assert.throws(() => f.samples.readPort.commit(token, () => assert.fail('旧脚位仍然写出')));
    } else accepted(f, token);
  }
});

test('船桨、视角、乘车输入和船位逐包提交，仅视角更新玩家角度，保留步行脚位和静止提醒', t => {
  const f = fixture(); t.after(f.close);
  accepted(f, f.tick({ x: 0.25, yaw: 10 }, true));
  assert.equal(f.tick({}, true), null);
  const before = f.samples.inspect(), step = { ...boat };
  const token = drive(f, () => true, step);
  assert.ok(token);
  step.x = 9; step.leftPaddle = false;
  const sub = f.samples.readPort.read(token);
  assert.ok(sub && !sub.signal.aborted);
  assert.equal(sub.packet, null);
  assert.deepEqual(sub.actions, []);
  assert.deepEqual(sub.packets, [
    { name: 'steer_boat', params: { leftPaddle: true, rightPaddle: true } },
    { name: 'look', params: { yaw: -30, pitch: 10, onGround: true } },
    { name: 'steer_vehicle', params: { sideways: 0, forward: Math.fround(0.98), jump: 0 } },
    { name: 'vehicle_move', params: { x: 2.25, y: 63.75, z: 4.5, yaw: -45, pitch: 0 } }
  ]);
  assert.ok(Object.isFrozen(sub.packets) && sub.packets.every(p => Object.isFrozen(p) && Object.isFrozen(p.params)));
  assert.equal(f.samples.readPort.read({ ...token }), null);
  for (let i = 0; i < 4; i++) {
    accepted(f, token);
    const lastSent=i<1?before.lastSent:{...before.lastSent,yaw:-30,pitch:10};
    assert.deepEqual(f.samples.inspect(), { ...before, lastSent, pending: i < 3 });
  }
  assert.equal(f.samples.readPort.read(token), null);
  assert.throws(() => accepted(f, token), /失效/);
});

test('船体移动只授予新物理修订，拒绝任意包、横移、下船、无效数值和访问器', t => {
  const f = fixture(); t.after(f.close);
  const issuer = f.samples.issuerPort;
  assert.equal(issuer.captureBoat(/** @type {any} */({}), boat, () => true), null);
  const context = f.contexts.beginFrame(50);
  assert.ok(issuer.observe(context));
  assert.equal(issuer.captureBoat(context, boat, () => true), null);
  f.contexts.finishFrame(context);
  let evaluated = false;
  for (const invalid of [{ name: 'position' }, { params: {} }, { sideways: 1 }, { jump: 2 }, { forward: 0.5 },
    { rightPaddle: false }, { leftPaddle: false, forward: 0 }, { leftPaddle: false, forward: -1 },
    { nextForward: 0.25 }, { nextTurn: 1 }, { nextTurn: 2, nextForward: 0 }, { turn: 1 }, { turn: -1, forward: 0 }, { turn: 2, forward: 0, rightPaddle: false },
    { x: NaN }, { y: Infinity }, { z: 30000001 }, { pitch: 91 }, { yaw: 1e100 }, { rightPaddle: 1 }]) {
    assert.throws(() => drive(f, () => true, /** @type {any} */({ ...boat, ...invalid })), TypeError);
  }
  assert.throws(() => drive(f, () => true, { ...boat, get x() { evaluated = true; return 0; } }), TypeError);
  assert.equal(evaluated, false);
  assert.equal(drive(f, () => false), null);
  for (const forward of /** @type {const} */([0, -1])) {
    const token = drive(f, () => true, { ...boat, leftPaddle: false, rightPaddle: false, forward, nextForward:forward });
    const sub = f.samples.readPort.read(token);
    assert.deepEqual(sub?.packets[2], { name: 'steer_vehicle', params: { sideways: 0, forward:Math.fround(0.98)*forward, jump: 0 } });
    for (let n = 0; n < 4; n++) accepted(f, token);
  }
});

test('物理给出的单桨转向同时约束桨、侧向输入和船位，不能与前进或下船混用',t=>{
  const f=fixture();t.after(f.close);
  for(const turn of /** @type {const} */([-1,1])){
    /** @type {BoatStep} */const step={...boat,forward:0,turn,nextForward:0,nextTurn:turn,leftPaddle:turn===1,rightPaddle:turn===-1};
    const token=drive(f,()=>true,step);
    assert.ok(token);
    const submission=f.samples.readPort.read(token);assert.ok(submission);
    assert.deepEqual(submission.packets.slice(0,3),[
      {name:'steer_boat',params:{leftPaddle:turn===1,rightPaddle:turn===-1}},
      {name:'look',params:{yaw:-30,pitch:10,onGround:false}},
      {name:'steer_vehicle',params:{sideways:-turn*Math.fround(0.98),forward:0,jump:0}}
    ]);
    for(let i=0;i<4;i++)accepted(f,token);
  }
});

test('任一船包提交前撤销控制均停止写出，恢复输入也不能续发旧帧', t => {
  for (let prefix = 0; prefix < 4; prefix++) {
    const f = fixture(); t.after(f.close);
    let valid = true;
    const token = drive(f, () => valid), sub = f.samples.readPort.read(token);
    assert.ok(sub);
    for (let n = 0; n < prefix; n++) accepted(f, token);
    valid = false;
    assert.throws(() => f.samples.readPort.commit(token, () => assert.fail('已撤销的船包仍写出')), /失效/);
    valid = true;
    assert.ok(sub.signal.aborted);
    assert.equal(f.samples.readPort.read(token), null);
    assert.equal(f.samples.inspect().pending, false);
    assert.equal(f.samples.inspect().uncertain, false);
    assert.equal(f.samples.inspect().lastSent?.x, 0);
  }
});

test('船位写出前复核会话、期限、玩家修订和输入核对期间的服务器校正', t => {
  for (const phase of ['generation', 'deadline', 'moved', 'dead', 'correction']) {
    const f = fixture(); t.after(f.close);
    let check = () => {};
    const token = drive(f, () => { check(); return true; });
    accepted(f, token); accepted(f, token); accepted(f, token);
    if (phase === 'generation') f.change({ executionGeneration: 2 });
    if (phase === 'deadline') f.clock.advanceTo(50, { deferCallbacks: true });
    if (phase === 'moved') f.player.physicalPort.update({ position: { x: 1, y: 64, z: 4, yaw: 0, pitch: 0 },
      velocity: { x: 0, y: 0, z: 0 } });
    if (phase === 'dead') f.player.applyHealth({ sequence: 5, health: 0, food: 20, saturation: 5 });
    if (phase === 'correction') check = () => {
      f.player.applyPosition({ sequence: 5, teleportId: 2, flags: 0, x: 8, y: 64, z: 0, yaw: 20, pitch: 0 }).complete();
    };
    assert.throws(() => f.samples.readPort.commit(token, () => assert.fail(phase)), /失效/);
    assert.equal(f.samples.readPort.read(token), null);
    assert.equal(f.samples.inspect().uncertain, false);
    assert.equal(f.samples.inspect().lastSent?.x, 0);
  }
});

test('驾驶首包过期以原样本和队列为准，早先撤销、首包已入写端或已写前缀均不能重新签发',async t=>{
  for(const phase of ['queue','verify','revoked','inside','prefix']){
    const f=fixture();t.after(f.close);
    const token=drive(f,()=>true,boat,12);assert.ok(token);
    const sub=f.samples.readPort.read(token);assert.ok(sub);assert.equal(sub.deadlineMonoMs,12);
    const {signal,deadlineMonoMs}=sub;
    if(phase==='prefix')accepted(f,token);
    let writes=0;
    const socket=Object.assign(new EventEmitter(),{
      /** @param {Buffer} _frame @param {(error?:Error|null)=>void} done */
      write(_frame,done){
        writes++;
        f.clock.advanceTo(12,{deferCallbacks:true});
        assert.equal(f.samples.readPort.read(token),null);
        assert.equal(f.samples.discardExpiredVehicle(token,true),false);
        done();return true;
      }
    });
    const sender=createOrderedPacketSender({socket,clock:f.clock,signal:new AbortController().signal,
      isConnected:()=>true,isCurrent:()=>true,encode:b=>b,onFailure(){}});
    try{
      const pending=sender.enqueue(Buffer.from([1]),{signal,deadlineMonoMs,commit(writeNow){
        if(phase==='verify')f.clock.advanceTo(12,{deferCallbacks:true});
        return f.samples.readPort.commit(token,writeNow);
      }});
      if(phase==='revoked')f.samples.invalidate();
      if(phase!=='verify'&&phase!=='inside')f.clock.advanceTo(12);
      let expired=false;
      if(phase==='inside')await assert.rejects(pending,error=>readOrderedWriteAttempt(error)===true&&
        error instanceof Error&&Reflect.get(error,'code')==='writeUncertain');
      else await assert.rejects(pending,error=>{
        const code=error instanceof Error?Reflect.get(error,'code'):null;
        expired=code==='expired';
        return readOrderedWriteAttempt(error)===false&&code===(phase==='queue'||phase==='prefix'?'expired':'cancelled');
      });
      assert.equal(writes,Number(phase==='inside'));
      assert.equal(f.samples.inspect().uncertain,phase==='inside');
      assert.equal(f.samples.discardExpiredVehicle(token,expired),phase==='queue'||phase==='verify',phase);
      assert.equal(f.samples.discardExpiredVehicle(token,true),false);
      assert.equal(f.samples.readPort.read(token),null);assert.throws(()=>accepted(f,token));
    }finally{sender.stop();}
  }
});

test('末包以实际套接字调用为界，最终检查失效和写端内重入取消分别结算',async t=>{
  assert.equal(readOrderedWriteAttempt(()=>false),null);
  for(const phase of ['deadline','cancelBefore','cancelInside','throwInside','accepted']){
    const f=fixture();t.after(f.close);
    const token=drive(f);assert.ok(token);
    const submission=f.samples.readPort.read(token);assert.ok(submission);
    for(let i=0;i<3;i++)accepted(f,token);
    const {signal,deadlineMonoMs}=submission;
    let armed=false,writes=0,inside=null;
    const socket=Object.assign(new EventEmitter(),{
      /** @param {Buffer} _frame @param {(error?:Error|null)=>void} done */
      write(_frame,done){
        writes++;
        if(phase==='cancelInside')inside=f.samples.revokeVehicle(token);
        done();
        if(phase==='throwInside')throw new Error('套接字未确认写入。');
        return true;
      }
    });
    const sender=createOrderedPacketSender({socket,clock:f.clock,signal:new AbortController().signal,
      isConnected:()=>true,encode:b=>b,onFailure(){},isCurrent(){
        if(armed&&phase==='deadline')f.clock.advanceTo(deadlineMonoMs,{deferCallbacks:true});
        if(armed&&phase==='cancelBefore')inside=f.samples.revokeVehicle(token);
        return true;
      }});
    try{
      const send=sender.enqueue(Buffer.from([1]),{signal,deadlineMonoMs,commit(writeNow){
        assert.equal(readOrderedWriteAttempt(writeNow),false);armed=true;
        return f.samples.readPort.commit(token,writeNow);
      }});
      const crossed=phase!=='deadline'&&phase!=='cancelBefore';
      if(phase==='accepted')assert.equal(readOrderedWriteAttempt(await send),true);
      else await assert.rejects(send,error=>readOrderedWriteAttempt(error)===crossed&&
        (phase!=='deadline'||error instanceof Error&&Reflect.get(error,'code')==='expired'));
      assert.equal(writes,Number(crossed),phase);
      if(phase.startsWith('cancel'))assert.equal(inside,crossed);
      assert.equal(f.samples.revokeVehicle(token),crossed);
      assert.equal(f.samples.inspect().uncertain,crossed&&phase!=='accepted',phase);
      assert.equal(f.samples.readPort.read(token),null);
      if(!crossed)assert.ok(drive(f));
    }finally{sender.stop();}
  }
});

test('船位写入未知后不补发，直到新的服务器校正才接纳新驾驶帧', t => {
  const f = fixture(); t.after(f.close);
  const token = drive(f);
  accepted(f, token); accepted(f, token); accepted(f, token);
  assert.throws(() => f.samples.readPort.commit(token, () => { throw new Error('船位写入未知'); }), /船位写入未知/);
  assert.equal(f.samples.inspect().uncertain, true);
  assert.equal(f.samples.inspect().lastSent?.x, 0);
  assert.equal(f.samples.readPort.read(token), null);
  assert.equal(drive(f), null);
  f.player.applyPosition({ sequence: 5, teleportId: 2, flags: 0, x: 3, y: 64, z: 0, yaw: 0, pitch: 0 }).complete();
  const next = drive(f);
  for (let i = 0; i < 4; i++) accepted(f, next);
  assert.equal(f.samples.inspect().lastSent?.x, 3);
});
