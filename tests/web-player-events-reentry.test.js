import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';
import { createRuntimeBot } from '../src/bootstrap/runtimeBot.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { createWebAuthorization } from '../src/management/webAuthorization.js';
import { createAuthorizedPlayerEvents } from '../src/management/playerEvents.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @param {import('node:test').TestContext} t */
function fixture(t) {
  const config = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'ReviewOnly' }] }, process.cwd());
  const bot = createRuntimeBot({ configuration: createWorkerConfigurationContract(config, 'A') });
  const clock = new FakeClock();
  const authorization = createWebAuthorization({ clock, knownBotNames: ['A'], mode: 'bearer', localPrincipal: null,
    principals: [{ name: 'p', roles: ['player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:SYNTHETIC' } }],
    bearerCredentials: [{ principalName: 'p', secret: 'synthetic-review-secret-0000000000' }], sessionTtlMs: 120000, idleTimeoutMs: 60000 });
  const identity = authorization.exchangeBearer('synthetic-review-secret-0000000000').identity;
  /** @type {()=>void} */ let onInspect = () => {};
  const application = createPlayerApplication({ bots: [{ ...bot, session: { ...bot.session, inspect() { onInspect(); return bot.session.inspect(); } } }],
    allowedBotNames: ['A'], defaultBotName: 'A', eventOptions: { clock } });
  const owner = createAuthorizedPlayerEvents({ application, authorization, identity });
  t.after(async () => { owner.dispose(); await application.dispose(); await authorization.dispose(); await bot.dispose();
    assert.equal(bot.inspect().connections, 0); assert.notEqual(bot.inspect().session.state, 'ready'); });
  return { bot, clock, authorization, application, owner, setHook(/** @type {()=>void} */ fn) { onInspect = fn; } };
}

/** @param {ReturnType<typeof createPlayerApplication>} application */
function remainingCapacity(application) {
  const opened = [];
  let rejection;
  try {
    for (let i = 0; i < 65; i++) opened.push(application.events.open());
  } catch (error) { rejection = /** @type {{code:string}} */ (error).code; }
  finally { for (const value of opened) value.subscription?.close(); }
  return { slots: opened.length, rejection };
}

test('normal neighbor: explicit close returns all 64 event subscription slots', async t => {
  const f = fixture(t), opened = f.owner.open();
  assert.equal(/** @type {any} */ (opened.snapshot).roles[0].ready, false);
  opened.subscription?.close();
  assert.deepEqual(remainingCapacity(f.application), { slots: 64, rejection: 'capacity' });
});

test('revocation inside real application snapshot must not leak the rejected open subscription', async t => {
  const f = fixture(t);
  f.setHook(() => { f.setHook(() => {}); f.authorization.revokePrincipal('p'); });
  assert.throws(() => f.owner.open(), error => /** @type {{code:string}} */ (error).code === 'unauthorized');
  const capacity = remainingCapacity(f.application);
  t.diagnostic(JSON.stringify({ afterRejectedRevokedOpen: capacity }));
  assert.deepEqual(capacity, { slots: 64, rejection: 'capacity' });
});

test('identity expiring during snapshot must not leak the rejected open subscription', async t => {
  const f = fixture(t);
  f.setHook(() => { f.setHook(() => {}); f.clock.advanceTo(60000, { deferCallbacks: true }); });
  assert.throws(() => f.owner.open(), error => /** @type {{code:string}} */ (error).code === 'unauthorized');
  assert.equal(f.authorization.inspect().activeSessions, 0);
  const capacity = remainingCapacity(f.application);
  t.diagnostic(JSON.stringify({ afterRejectedExpiredOpen: capacity }));
  assert.deepEqual(capacity, { slots: 64, rejection: 'capacity' });
});

test('normal neighbor: revoke after registration releases subscription and denies pending delivery', async t => {
  const f = fixture(t), opened = f.owner.open();
  const read = opened.subscription?.next();
  const denied = assert.rejects(read ?? Promise.resolve(), error => /** @type {{code:string}} */ (error).code === 'unauthorized');
  f.authorization.revokePrincipal('p'); await denied;
  assert.deepEqual(remainingCapacity(f.application), { slots: 64, rejection: 'capacity' });
});
