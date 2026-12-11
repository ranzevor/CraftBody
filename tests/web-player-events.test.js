import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebAuthorization, WebAuthorizationError } from '../src/management/webAuthorization.js';
import { createAuthorizedPlayerEvents } from '../src/management/playerEvents.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const signal = new AbortController().signal;
/** @param {string} code */
const error = code => /** @param {unknown} value */ value => value instanceof WebAuthorizationError && value.code === code;
function authorizationFixture() {
  const clock = new FakeClock();
  const roles = /** @type {const} */ (['player', 'manager', 'developer', 'viewer']);
  const credentials = roles.map((role, index) => ({ principalName: role, secret: String(index + 1).repeat(32) }));
  const authorization = createWebAuthorization({ clock, knownBotNames: ['A', 'B'], mode: 'bearer', localPrincipal: null,
    principals: roles.map(role => ({ name: role, roles: [role], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:' + role } })),
    bearerCredentials: credentials, sessionTtlMs: 120000, idleTimeoutMs: 60000 });
  const identities = credentials.map(entry => authorization.exchangeBearer(entry.secret).identity);
  return { authorization, clock, identities };
}

test('角色独立、Bot过滤和身份游标封闭；新登录不能借旧身份续接', async t => {
  const f = playerApplicationFixture(), a = authorizationFixture(); t.after(f.close); t.after(a.authorization.dispose);
  for (const identity of a.identities.slice(1)) assert.throws(() => createAuthorizedPlayerEvents({ application: f.application, authorization: a.authorization, identity }), error('forbidden'));
  const owner = createAuthorizedPlayerEvents({ application: f.application, authorization: a.authorization, identity: a.identities[0] }); t.after(owner.dispose);
  const initial = owner.open(); assert.deepEqual(/** @type {any} */ (initial).snapshot.roles.map((/** @type {any} */ role) => role.name), ['A']);
  assert.throws(() => owner.open({ botNames: ['B'] }), error('forbidden'));
  const secondIdentity = a.authorization.exchangeBearer('1'.repeat(32)).identity;
  assert.throws(() => createAuthorizedPlayerEvents({ application: f.application, authorization: a.authorization, identity: secondIdentity }), error('forbidden'));
  const secondApp = createPlayerApplication({ bots: f.bots, allowedBotNames: ['A'], defaultBotName: 'A', eventOptions: { clock: f.clock } }); t.after(secondApp.dispose);
  const second = createAuthorizedPlayerEvents({ application: secondApp, authorization: a.authorization, identity: secondIdentity }); t.after(second.dispose);
  assert.equal(second.open({ cursor: initial.cursor }).reason, 'streamChanged');
  initial.subscription?.close();
});

test('撤权清空已排队通知且拒绝已唤醒未交付结果；终态生成继续', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), a = authorizationFixture(); t.after(f.close); t.after(a.authorization.dispose);
  const owner = createAuthorizedPlayerEvents({ application: f.application, authorization: a.authorization, identity: a.identities[0] });
  const opened = owner.open(), pending = opened.subscription?.next();
  const denied = assert.rejects(pending ?? Promise.resolve(), error('unauthorized'));
  const operation = f.application.call('wait_for', { intent: 'duration', durationMs: 10 }, { requestKey: 'revoked', signal });
  a.authorization.revokePrincipal('player'); await operation; await denied; await flush();
  assert.throws(() => owner.open(), error('unauthorized')); await assert.rejects(opened.subscription?.next() ?? Promise.resolve(), error('unauthorized'));
  clock.advanceTo(10); await flush();
  assert.equal(f.bots[0].queue.list()[0].status, 'succeeded');
  assert.equal(/** @type {any} */ (f.application.events.snapshot()).snapshot.operations[0].operations[0].state, 'completed');
});

test('身份精确到期自动关闭订阅；延迟expiry回调也不能读取通知', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), a = authorizationFixture(); t.after(f.close); t.after(a.authorization.dispose);
  const owner = createAuthorizedPlayerEvents({ application: f.application, authorization: a.authorization, identity: a.identities[0] });
  const initial = owner.open();
  await f.application.call('wait_for', { intent: 'duration', durationMs: 10 }, { requestKey: 'expires', signal }); await flush();
  a.clock.advanceTo(60000, { deferCallbacks: true });
  await assert.rejects(initial.subscription?.next() ?? Promise.resolve(), error('unauthorized'));
  assert.equal(a.authorization.inspect().activeSessions, 3);
  owner.dispose(); owner.dispose();
});

test('同Bot不同application只收到自己操作，生命周期可共同观察', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const other = createPlayerApplication({ bots: f.bots, allowedBotNames: ['A'], defaultBotName: 'A', eventOptions: { clock } }); t.after(other.dispose);
  const first = f.application.events.open({ botNames: ['A'] }), second = other.events.open();
  await f.application.call('wait_for', { intent: 'duration', durationMs: 10 }, { requestKey: 'only-first', signal }); await flush();
  assert.equal((await first.subscription?.next())?.value.type, 'ACTION_STARTED');
  clock.advanceTo(10); await flush(); assert.equal((await first.subscription?.next())?.value.type, 'ACTION_SETTLED');
  assert.equal(/** @type {any} */ (other.events.snapshot()).snapshot.operations[0].operations.length, 0);
  f.bots[0].session.disconnect();
  assert.equal((await second.subscription?.next())?.value.type, 'BOT_LIFECYCLE');
  assert.equal((await first.subscription?.next())?.value.type, 'BOT_LIFECYCLE');
  first.subscription?.close(); second.subscription?.close();
});
