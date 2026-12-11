import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { createMotionInputProgress, createMotionReceipts, jumpMotionResult, MotionControlError } from '../src/application/motionActions.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { formArguments, playerResultText } from '../web/shared.js';

const signal = new AbortController().signal;
const req = (/** @type {string} */ requestKey) => ({ requestKey, signal });
const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

/** 离线应用与控制状态测试夹具；会话与运动控制器均为测试假实现，不构成真实游戏证据。
 * @param {{clock?:FakeClock,ceilingBlocked?:boolean}} [options] */
function motionFixture({ clock = new FakeClock(), ceilingBlocked = false } = {}) {
  const base = playerApplicationFixture({ clock, maxTimeoutMs: 2000 });
  const calls = { orient: /** @type {any[]} */ ([]), input: /** @type {any[]} */ ([]), jump: /** @type {any[]} */ ([]), stopMotion: 0 };
  /** @type {{resolve:(res:any)=>void}|null} */ let activeDirect = null;
  /** @type {{cancel:()=>void}|null} */ let activeJump = null;

  const bots = base.bots.map((bot, idx) => ({
    ...bot,
    motionControl: idx === 0 ? {
      maxInputDurationMs: 250,
      /** @param {any} args @param {AbortSignal} abortSignal */
      async orient(args, abortSignal) {
        calls.orient.push(args);
        if (abortSignal.aborted) throw new MotionControlError('cancelled', '已取消', true);
        const yaw = args.yaw !== undefined ? args.yaw : -90;
        const pitch = args.pitch !== undefined ? args.pitch : 0;
        return { outcome: /** @type {const} */ ('achieved'), data: { yaw, pitch, sentToServer: true, message: null } };
      },
      /** @param {any} args @param {AbortSignal} abortSignal */
      async input(args, abortSignal) {
        calls.input.push(args);
        if (abortSignal.aborted) throw new MotionControlError('cancelled', '已取消', true);
        const start = { x: 0.5, y: 64, z: 0.5, yaw: args.yaw ?? 0, pitch: args.pitch ?? 0 };
        const end = { x: 0.5, y: 64, z: args.forward ? 1.5 : 0.5, yaw: start.yaw, pitch: start.pitch };
        return await new Promise(resolve => {
          let stopped = false;
          activeDirect = { resolve: val => { stopped = true; resolve(val); } };
          const cancel = clock.scheduleAt(clock.nowMonoMs() + args.durationMs, () => {
            if (activeDirect && !stopped) activeDirect = null;
            resolve({
              outcome: 'achieved',
              data: {
                durationMs: args.durationMs, elapsedMs: args.durationMs, ticksStepped: Math.max(1, Math.floor(args.durationMs / 50)),
                startPosition: start, endPosition: end, displacement: { x: 0, y: 0, z: end.z - start.z },
                onGround: true, sprinting: Boolean(args.sprint), sneaking: Boolean(args.sneak), pose: args.sneak ? 5 : 0,
                inputReleased: true, sentToServer: true, message: null
              }
            });
          });
          abortSignal.addEventListener('abort', () => { cancel(); }, { once: true });
        });
      },
      /** @param {any} args @param {import('../src/contracts/kernel.js').ActionContext} context */
      async jump(args, context) {
        calls.jump.push(args);
        if (ceilingBlocked) {
          return jumpMotionResult({ startY: 64, peakY: 64, endY: 64, tookOff: false, landed: false, horizontalDisplacement: 0, sentToServer: true, uncertain: false, interrupted: false });
        }
        return await new Promise(resolve => {
          let finished = false;
          const finish = (/** @type {boolean} */ landed, /** @type {boolean} */ interrupted) => {
            if (finished) return;
            finished = true; activeJump = null;
            resolve(jumpMotionResult({ startY: 64, peakY: 65.25, endY: landed ? 64 : 65.1, tookOff: true, landed, horizontalDisplacement: args.forward ? 0.5 : 0, sentToServer: true, uncertain: false, interrupted }));
          };
          const cancel = clock.scheduleAt(clock.nowMonoMs() + 300, () => finish(true, false));
          activeJump = { cancel: () => { cancel(); finish(false, true); } };
          context.signal.addEventListener('abort', () => { cancel(); finish(false, true); }, { once: true });
        });
      },
      stopMotion() {
        calls.stopMotion++;
        let stoppedDirectInput = false;
        if (activeDirect) {
          stoppedDirectInput = true;
          const current = activeDirect; activeDirect = null;
          current.resolve({
            outcome: 'partial',
            data: {
              durationMs: 250, elapsedMs: 50, ticksStepped: 1,
              startPosition: { x: 0.5, y: 64, z: 0.5, yaw: 0, pitch: 0 },
              endPosition: { x: 0.5, y: 64, z: 0.7, yaw: 0, pitch: 0 },
              displacement: { x: 0, y: 0, z: 0.2 }, onGround: true, sprinting: false, sneaking: false, pose: 0,
              inputReleased: true, sentToServer: true, message: '方向控制已被停止并释放输入。'
            }
          });
        }
        activeJump?.cancel();
        return { stoppedDirectInput };
      }
    } : undefined
  }));
  const app = createPlayerApplication({ bots, allowedBotNames: ['A', 'B'], defaultBotName: 'A', maxTimeoutMs: 2000 });
  return {
    app, bots, calls, clock,
    close: async () => { await app.dispose(); await base.close(); }
  };
}

test('前进后缺失邻区只完成转向，保留实际迈出的距离和着地事实', () => {
  const start = { x: 1, y: 64, z: 15.65, yaw: 0, pitch: 0 };
  const moved = { ...start, z: 15.748 };
  const progress = createMotionInputProgress(start);
  const flags = { reason: null, inputFrame: null, motionToken: null, jumped: false, sprinting: false, sneaking: false, pose: 0 };
  progress.consume({ ...flags, status: 'stepped', step: { status: 'applied', reason: null,
    movement: { x: 0, y: 0, z: 0.098 }, position: moved, velocity: { x: 0, y: 0, z: 0.05 }, onGround: true, stepped: false, worldRevision: 1 } });
  progress.missMovement();
  progress.consume({ ...flags, status: 'oriented', step: null });
  const result = progress.snapshot({ yaw: 45, pitch: 2 });
  assert.deepEqual(result.endPosition, { ...moved, yaw: 45, pitch: 2 });
  assert.equal(result.ticksStepped, 1);
  assert.equal(result.physical?.step?.onGround, true);
  assert.equal(result.missingMovement, true);
});

test('实际写入的前缀保留在失败收据中，未发出的起跳不能完成动作', async () => {
  const receipts = createMotionReceipts();
  await receipts.observe(Promise.resolve({ status: 'dropped', reason: 'expired', packets: 1 }));
  assert.equal(receipts.sent(), true);
  assert.equal(receipts.dropped(), true);
  assert.equal(receipts.uncertain(), false);
  await receipts.observe(Promise.resolve({ status: 'dropped', reason: 'writeUncertain' }));
  await receipts.settle();
  assert.equal(receipts.uncertain(), true);
  const view = createMotionReceipts(), keys = createMotionReceipts();
  const combined = Promise.resolve(/** @type {const} */ ({ status: 'dropped', reason: 'expired',
    packets: 1, packetNames: ['entity_action', 'look'] }));
  await Promise.all([view.observe(combined, 'view'), keys.observe(combined, 'motion')]);
  assert.deepEqual([view.sent(), view.dropped(), keys.sent(), keys.dropped()], [false, true, true, false]);
  const observed = { startY: 64, peakY: 65, endY: 64, tookOff: true, landed: true,
    horizontalDisplacement: 0, uncertain: false, interrupted: false };
  assert.equal(jumpMotionResult({ ...observed, sentToServer: false }).outcome, 'unmet');
  assert.equal(jumpMotionResult({ ...observed, sentToServer: true, dropped: true }).outcome, 'partial');
});

test('control_motion参数校验、orient角度与坐标和input上限边界', async t => {
  const f = motionFixture(); t.after(f.close);
  for (const invalidOrient of [
    { intent: 'orient' },
    { intent: 'orient', yaw: 10 },
    { intent: 'orient', x: 1, y: 2 },
    { intent: 'orient', yaw: 10, pitch: 5, x: 1, y: 2, z: 3 },
    { intent: 'orient', yaw: 999, pitch: 0 }
  ]) {
    await assert.rejects(f.app.call('control_motion', invalidOrient, req('bad-orient-' + JSON.stringify(invalidOrient))),
      error => error instanceof PlayerToolError && error.code === 'invalidParameters');
  }
  const byAngle = /** @type {any} */ (await f.app.call('control_motion', { intent: 'orient', yaw: 45, pitch: -15 }, req('orient-1')));
  assert.equal(byAngle.kind, 'result'); assert.equal(byAngle.outcome, 'achieved');
  assert.equal(byAngle.data.yaw, 45); assert.equal(byAngle.data.pitch, -15);
  const byPoint = /** @type {any} */ (await f.app.call('control_motion', { intent: 'orient', x: 5, y: 65.62, z: 0.5 }, req('orient-2')));
  assert.equal(byPoint.outcome, 'achieved');

  await assert.rejects(f.app.call('control_motion', { intent: 'input', durationMs: 50 }, req('no-key')),
    error => error instanceof PlayerToolError && error.code === 'invalidParameters');
  await assert.rejects(f.app.call('control_motion', { intent: 'input', forward: true, durationMs: 251 }, req('over-budget')),
    error => error instanceof PlayerToolError && error.code === 'invalidParameters');

  const inputPromise = f.app.call('control_motion', { intent: 'input', forward: true, sprint: true, durationMs: 200 }, req('input-1'));
  f.clock.advanceTo(200);
  const walked = /** @type {any} */ (await inputPromise);
  assert.equal(walked.outcome, 'achieved');
  assert.equal(walked.data.sprinting, true);
  assert.equal(walked.data.inputReleased, true);
  assert.equal(walked.data.sentToServer, true);
});

test('jump返回accepted并收敛completed/unmet/partial，stop_motion释放直接与排队运动且隔离Bot', async t => {
  const clock = new FakeClock(), f = motionFixture({ clock }); t.after(f.close);
  const idleStop = /** @type {any} */ (await f.app.call('control_operations', { intent: 'stop_motion' }, req('stop-idle')));
  assert.equal(idleStop.kind, 'result'); assert.equal(idleStop.outcome, 'not_applicable'); assert.equal(idleStop.data.stopped, false);

  // 触发一次成功跳跃并检查 inspect_operations.status
  const accepted = /** @type {any} */ (await f.app.call('control_motion', { intent: 'jump', forward: true }, req('jump-ok')));
  assert.equal(accepted.kind, 'accepted'); assert.ok(accepted.operation.ref);
  await flush();
  clock.advanceTo(300);
  await flush();
  const status = /** @type {any} */ (await f.app.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, req('jump-status')));
  assert.equal(status.data.operation.state, 'completed');
  assert.equal(status.data.operation.outcome, 'achieved');
  assert.equal(status.data.operation.data.tookOff, true);
  assert.equal(status.data.operation.data.landed, true);

  // Bot B 未配 motionControl，不应越权访问 Bot A 且明确报不可用
  const roles = /** @type {any} */ (await f.app.call('get_game_context', { intent: 'roles' }, req('roles')));
  const roleB = roles.data.roles.find((/** @type {any} */ r) => r.name === 'B').roleRef;
  await assert.rejects(f.app.call('control_motion', { intent: 'orient', roleRef: roleB, yaw: 0, pitch: 0 }, req('b-orient')),
    error => error instanceof PlayerToolError && error.code === 'capabilityUnavailable');

  // 运行中的 jump + 排队中的 jump 均被 stop_motion 清理
  const j1 = /** @type {any} */ (await f.app.call('control_motion', { intent: 'jump' }, req('j1')));
  const j2 = /** @type {any} */ (await f.app.call('control_motion', { intent: 'jump' }, req('j2')));
  await flush();
  const stopAll = /** @type {any} */ (await f.app.call('control_operations', { intent: 'stop_motion' }, req('stop-all')));
  assert.equal(stopAll.outcome, 'achieved');
  assert.equal(stopAll.data.stopped, true);
  assert.equal(stopAll.data.cancelledQueuedCount, 1);
  assert.ok(stopAll.data.interruptedOperation);
  await flush();
  const s1 = /** @type {any} */ (await f.app.call('inspect_operations', { intent: 'status', operationRef: j1.operation.ref }, req('s1')));
  const s2 = /** @type {any} */ (await f.app.call('inspect_operations', { intent: 'status', operationRef: j2.operation.ref }, req('s2')));
  assert.equal(s1.data.operation.state, 'interrupted');
  assert.equal(s1.data.operation.outcome, 'partial');
  assert.equal(s2.data.operation.state, 'cancelled');

  // 活动 direct input 被 stop_motion 中断后立即释放
  const runningInput = f.app.call('control_motion', { intent: 'input', forward: true, durationMs: 250 }, req('input-stop'));
  await flush();
  const stopDirect = /** @type {any} */ (await f.app.call('control_operations', { intent: 'stop_motion' }, req('stop-direct')));
  assert.equal(stopDirect.outcome, 'achieved');
  assert.equal(stopDirect.data.stoppedDirectInput, true);
  const directOutcome = /** @type {any} */ (await runningInput);
  assert.equal(directOutcome.outcome, 'partial');
  assert.equal(directOutcome.data.inputReleased, true);
});

test('天花板受阻无法起跳返回unmet及准确提示，Web共享参数与结果格式化正常', async t => {
  const f = motionFixture({ ceilingBlocked: true }); t.after(f.close);
  const blocked = /** @type {any} */ (await f.app.call('control_motion', { intent: 'jump' }, req('jump-blocked')));
  await flush();
  const status = /** @type {any} */ (await f.app.call('inspect_operations', { intent: 'status', operationRef: blocked.operation.ref }, req('jump-blocked-status')));
  assert.equal(status.data.operation.state, 'failed');
  assert.equal(status.data.operation.outcome, 'unmet');
  assert.equal(status.data.operation.data.message, '未观察到本次跳跃起飞。');

  const parsed = formArguments({ yaw: { type: 'number' }, durationMs: { type: 'integer' }, forward: { type: 'boolean' } }, [['yaw', '-90.5'], ['durationMs', '250'], ['forward', 'true']]);
  assert.deepEqual(parsed, { yaw: -90.5, durationMs: 250, forward: true });
  const text = playerResultText(status);
  assert.match(text, /未观察到本次跳跃起飞/);
});
