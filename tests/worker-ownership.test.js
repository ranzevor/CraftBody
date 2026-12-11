import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';

function fixture() {
  const base = createMonotonicClock();
  /** @type {(()=>void)|null} */ let scheduled = null;
  /** @type {(()=>void)|null} */ let cancelled = null;
  let nextAsyncRelease = false;
  const clock = { ...base,
    /** @param {number} deadline @param {()=>void} callback */
    scheduleAt(deadline, callback) {
      const cancel = base.scheduleAt(deadline, callback), malformed = nextAsyncRelease; nextAsyncRelease = false;
      const hook = scheduled; scheduled = null; hook?.();
      return () => {
        cancel(); const hook = cancelled; cancelled = null; hook?.();
        if (malformed) return /** @type {void} */ (/** @type {unknown} */ (Promise.resolve()));
      };
    }
  };
  const supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 1, startupTimeoutMs: 15000, shutdownTimeoutMs: 3000 });
  const config = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }], scheduler: { cleanupTimeoutMs: 1000 } }, process.cwd());
  return { supervisor, projection: createWorkerConfigurationContract(config, 'A'),
    onSchedule: (/** @type {()=>void} */ hook) => { scheduled = hook; }, onCancel: (/** @type {()=>void} */ hook) => { cancelled = hook; },
    asyncRelease: () => { nextAsyncRelease = true; },
    close: async () => { await supervisor.dispose(); base.dispose(); }
  };
}

test('真实worker的roles读请求由应用关闭取消，不能先报closed而留下IPC与计时器', { timeout: 20000 }, async t => {
  const f = fixture(), worker = await f.supervisor.start(f.projection);
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A' });
  t.after(async () => { await application.dispose(); await f.close(); });
  /** @type {ReturnType<typeof application.dispose>|null} */ let closing = null;
  f.onSchedule(() => { closing = application.dispose(); });
  const call = application.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles-close', signal: new AbortController().signal }).catch(error => error);
  assert.ok(closing);
  const result = await /** @type {ReturnType<typeof application.dispose>} */ (/** @type {unknown} */ (closing));
  const observed = worker.inspect();
  await call;
  assert.deepEqual({ status: result.status, pendingRequests: observed.pendingRequests, pendingTimers: observed.pendingTimers },
    { status: 'closed', pendingRequests: 0, pendingTimers: 0 });
  assert.equal((await worker.invoke('bot.inspect', {})).session.state, 'idle');
});

test('真实worker应用dispose在取消器同步重入前固定同一个Promise', { timeout: 20000 }, async t => {
  const f = fixture(), worker = await f.supervisor.start(f.projection);
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A' });
  t.after(async () => { await application.dispose(); await f.close(); });
  const scheduled = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => f.onSchedule(resolve));
  const call = application.call('get_game_context', { intent: 'player' }, { requestKey: 'opening', signal: new AbortController().signal }).catch(error => error);
  await scheduled;
  /** @type {ReturnType<typeof application.dispose>|null} */ let again = null;
  f.onCancel(() => { again = application.dispose(); });
  const first = application.dispose();
  assert.ok(again); assert.equal(again, first);
  assert.equal((await first).status, 'closed'); await call;
  assert.equal((await worker.invoke('bot.inspect', {})).channel.applications, 0);
});

test('真实worker拒绝异步计时取消器，保留未核实释放而不误报closed', { timeout: 20000 }, async t => {
  const f = fixture(), worker = await f.supervisor.start(f.projection); t.after(f.close);
  f.asyncRelease();
  const result = await worker.invoke('bot.inspect', {}).then(() => ({ ok: true }), error => ({ ok: false, error }));
  const closing = await worker.dispose();
  assert.equal(result.ok, false); assert.notEqual(closing.status, 'closed'); assert.equal(closing.exited, true); assert.ok(closing.pendingTimers > 0);
});
