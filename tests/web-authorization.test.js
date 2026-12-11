import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebAuthorization, WebAuthorizationError } from '../src/management/webAuthorization.js';
import { FakeClock } from './helpers/fakeClock.js';
/** @param {string} code */
const error = code => /** @param {unknown} value */ value => value instanceof WebAuthorizationError && value.code === code;
/** @param {any} [overrides] */
function local(overrides = {}) {
  const clock = new FakeClock();
  const auth = createWebAuthorization({ principals: [{ name: 'local', roles: ['manager', 'player'], botNames: ['A'], auth: { mode: 'localToken' } }],
    knownBotNames: ['A', 'B'], mode: 'localToken', localPrincipal: 'local', clock, sessionTtlMs: 120000, idleTimeoutMs: 60000, ...overrides });
  return { auth, clock };
}
/** @param {any} [overrides] */
function bearer(overrides = {}) {
  const clock = new FakeClock(), alpha = 'a'.repeat(32), beta = 'b'.repeat(32);
  const auth = createWebAuthorization({ principals: [
    { name: 'alpha', roles: ['player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:ALPHA' } },
    { name: 'beta', roles: ['viewer'], botNames: ['B'], auth: { mode: 'bearer', secretRef: 'env:BETA' } }],
    knownBotNames: ['A', 'B'], mode: 'bearer', localPrincipal: null, bearerCredentials: [{ principalName: 'alpha', secret: alpha }, { principalName: 'beta', secret: beta }],
    clock, sessionTtlMs: 120000, idleTimeoutMs: 60000, ...overrides });
  return { auth, clock, alpha, beta };
}

test('本机令牌重发作废、只兑换一次；身份不可伪造、角色和Bot精确授权', async t => {
  const { auth, clock } = local(); t.after(() => auth.dispose());
  const old = auth.issueLocalToken(), next = auth.issueLocalToken();
  assert.match(next.token, /^[A-Za-z0-9_-]{43}$/); assert.notEqual(old.token, next.token);
  assert.throws(() => auth.exchangeLocalToken(old.token), error('unauthorized'));
  const session = auth.exchangeLocalToken(next.token);
  assert.throws(() => auth.exchangeLocalToken(next.token), error('unauthorized'));
  assert.equal(auth.authenticate(session.token), session.identity);
  assert.deepEqual(session.identity, {}); assert.ok(Object.isFrozen(session.identity));
  assert.equal(auth.requireRole(session.identity, 'manager', 'A'), true);
  assert.equal(auth.requireRole(session.identity, 'player', 'A'), true);
  assert.throws(() => auth.requireRole(session.identity, 'viewer', 'A'), error('forbidden'));
  assert.throws(() => auth.requireRole(session.identity, 'player', 'B'), error('forbidden'));
  assert.throws(() => auth.requireRole({}, 'player', 'A'), error('unauthorized'));
  assert.throws(() => auth.requireRole({ ...session.identity }, 'manager'), error('unauthorized'));
  assert.throws(() => auth.requireCsrf(session.identity, session.token), error('forbidden'));
  assert.equal(auth.requireCsrf(session.identity, session.csrfToken), true);
  assert.equal(auth.inspect().pendingLocalToken, false); assert.equal(clock.pendingCount, 1);
  const projected = auth.describe(session.identity);
  assert.deepEqual(projected.botNames, ['A']); assert.ok(Object.isFrozen(projected.roles));
  assert.equal(JSON.stringify({ projected, state: auth.inspect() }).includes(session.token), false);
});

test('本机令牌在60秒精确失效，回调延迟不能延长；合法邻例有效', async t => {
  const { auth, clock } = local(); t.after(() => auth.dispose());
  const first = auth.issueLocalToken();
  clock.advanceTo(59999, { deferCallbacks: true });
  const session = auth.exchangeLocalToken(first.token); assert.equal(auth.requireRole(session.identity, 'player', 'A'), true);
  const next = auth.issueLocalToken();
  clock.advanceTo(119999, { deferCallbacks: true });
  assert.throws(() => auth.exchangeLocalToken(next.token), error('unauthorized'));
  assert.equal(auth.inspect().pendingLocalToken, false);
});

test('会话空闲续期受绝对期限约束；到期无论计时器是否执行均不可访问', async t => {
  const { auth, clock } = local(); t.after(() => auth.dispose());
  const session = auth.exchangeLocalToken(auth.issueLocalToken().token);
  clock.advanceTo(59999, { deferCallbacks: true }); auth.authenticate(session.token);
  assert.equal(auth.describe(session.identity).expiresInMs, 60000);
  clock.advanceTo(119998, { deferCallbacks: true }); auth.authenticate(session.token);
  assert.equal(auth.describe(session.identity).expiresInMs, 2);
  clock.advanceTo(120000, { deferCallbacks: true });
  assert.throws(() => auth.authenticate(session.token), error('unauthorized'));
  assert.equal(auth.inspect().activeSessions, 0); assert.equal(clock.pendingCount, 0);
});

test('bearer按UTF8字节验长度、只保留散列；相同材料不能赋给两个主体', async t => {
  const secret = '😀'.repeat(8), copy = Buffer.from(secret), supplied = Buffer.from(copy);
  const { auth } = bearer({ bearerCredentials: [{ principalName: 'alpha', secret: supplied }, { principalName: 'beta', secret: 'b'.repeat(32) }] });
  t.after(() => auth.dispose());
  assert.deepEqual(supplied, copy); supplied.fill(0);
  const session = auth.exchangeBearer(secret);
  assert.equal(session.principal, 'alpha'); assert.equal(auth.requireRole(session.identity, 'player', 'A'), true);
  for (const token of ['a'.repeat(31), 'a'.repeat(4097), null, { secret }]) assert.throws(() => auth.exchangeBearer(token), error('unauthorized'));
  assert.equal(JSON.stringify(session).includes(secret), false);
  assert.equal(JSON.stringify(session).includes('env:ALPHA'), false);
  assert.throws(() => bearer({ bearerCredentials: [{ principalName: 'alpha', secret }, { principalName: 'beta', secret }] }), /不能共用/);
  assert.throws(() => auth.exchangeLocalToken('a'.repeat(43)), error('unauthorized'));
  assert.throws(() => auth.issueLocalToken(), error('forbidden'));
});

test('撤销只影响主体自身，关闭通知一次，跨实例和跨Bot身份均不能复用', async t => {
  const f = bearer(), other = bearer(); t.after(() => f.auth.dispose()); t.after(() => other.auth.dispose());
  const a = f.auth.exchangeBearer(f.alpha), b = f.auth.exchangeBearer(f.beta);
  /** @type {string[]} */ const notifications = [];
  f.auth.subscribe(a.identity, reason => { notifications.push(reason); });
  f.auth.subscribe(b.identity, reason => { notifications.push('beta-' + reason); });
  assert.throws(() => other.auth.requireRole(a.identity, 'player', 'A'), error('unauthorized'));
  assert.throws(() => f.auth.requireRole(b.identity, 'viewer', 'A'), error('forbidden'));
  f.auth.revokePrincipal('alpha'); f.auth.revokePrincipal('alpha');
  assert.deepEqual(notifications, ['revoked']);
  assert.throws(() => f.auth.authenticate(a.token), error('unauthorized'));
  assert.throws(() => f.auth.exchangeBearer(f.alpha), error('unauthorized'));
  assert.equal(f.auth.authenticate(b.token), b.identity);
  assert.equal(f.auth.requireRole(b.identity, 'viewer', 'B'), true);
  assert.throws(() => f.auth.requireRole(b.identity, 'manager'), error('forbidden'));
  f.auth.logout(b.identity); assert.deepEqual(notifications, ['revoked', 'beta-logout']);
  assert.equal(f.clock.pendingCount, 0);
});

test('会话容量不挤掉有效会话；容量失败不消耗待兑换本机令牌', async t => {
  const { auth } = local({ maxSessions: 2 }); t.after(() => auth.dispose());
  const a = auth.exchangeLocalToken(auth.issueLocalToken().token);
  const b = auth.exchangeLocalToken(auth.issueLocalToken().token), next = auth.issueLocalToken();
  assert.throws(() => auth.exchangeLocalToken(next.token), error('capacity'));
  assert.equal(auth.authenticate(a.token), a.identity); assert.equal(auth.authenticate(b.token), b.identity);
  auth.logout(a.identity);
  const c = auth.exchangeLocalToken(next.token);
  assert.equal(auth.authenticate(c.token), c.identity); assert.equal(auth.inspect().activeSessions, 2);
});

test('订阅有界、退订有效，关闭回调重入仍复用同一关闭Promise', async () => {
  const { auth, clock } = local({ maxSubscriptionsPerSession: 2 });
  const session = auth.exchangeLocalToken(auth.issueLocalToken().token);
  /** @type {Promise<unknown>|null} */ let nested = null;
  const release = auth.subscribe(session.identity, () => { throw new Error('must not run'); }); release();
  auth.subscribe(session.identity, () => { nested = auth.dispose(); });
  auth.subscribe(session.identity, () => Promise.reject(new Error('listener private diagnostic')));
  assert.throws(() => auth.subscribe(session.identity, () => {}), error('capacity'));
  const closed = auth.dispose(); assert.equal(closed, nested); assert.equal(auth.dispose(), closed);
  assert.deepEqual(await closed, { status: 'closed', activeSessions: 0 }); assert.equal(clock.pendingCount, 0);
  assert.throws(() => auth.authenticate(session.token), error('unavailable'));
});

test('单调时钟倒退、非数或异常均撤销会话，不伪装成功关闭', async () => {
  for (const mode of ['backwards', 'nan', 'throws']) {
    const clock = new FakeClock(1000); let broken = false;
    const port = { nowMonoMs: () => {
      if (!broken) return clock.nowMonoMs();
      if (mode === 'throws') throw new Error('private clock error');
      return mode === 'nan' ? NaN : 999;
    }, scheduleAt: clock.scheduleAt.bind(clock), waitUntil: clock.waitUntil.bind(clock) };
    const { auth } = local({ clock: port });
    const session = auth.exchangeLocalToken(auth.issueLocalToken().token); broken = true;
    assert.throws(() => auth.authenticate(session.token), error('unavailable'));
    assert.equal(auth.inspect().activeSessions, 0);
    assert.deepEqual(await auth.dispose(), { status: 'failed', activeSessions: 0 }); assert.equal(clock.pendingCount, 0);
  }
});

test('计时器释放失败留下失败终态，并继续撤销其余会话', async () => {
  const clock = new FakeClock(); let fail = false;
  const port = { nowMonoMs: () => clock.nowMonoMs(), waitUntil: clock.waitUntil.bind(clock),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const cancel = clock.scheduleAt(deadline, callback);
      return () => { if (fail) throw Error('cancel private error'); cancel(); };
    } };
  const f = bearer({ clock: port }), a = f.auth.exchangeBearer(f.alpha), b = f.auth.exchangeBearer(f.beta);
  /** @type {string[]} */ const reasons = [];
  f.auth.subscribe(a.identity, reason => { reasons.push('alpha-' + reason); });
  f.auth.subscribe(b.identity, reason => { reasons.push('beta-' + reason); }); fail = true;
  assert.throws(() => f.auth.authenticate(a.token), error('unavailable'));
  assert.equal(f.auth.inspect().activeSessions, 0);
  assert.equal(reasons.length, 2); assert.ok(reasons.every(reason => reason.endsWith('unavailable')));
  assert.equal((await f.auth.dispose()).status, 'failed'); assert.equal(clock.pendingCount, 2);
  clock.advanceTo(120000); assert.equal(clock.pendingCount, 0);
});

test('会话建立过程中已到期不能返回有效身份，提前触发的回调使服务关闭', async () => {
  const clock = new FakeClock(); let installCost = 0, early = false;
  const port = { nowMonoMs: () => clock.nowMonoMs(), waitUntil: clock.waitUntil.bind(clock),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const cancel = clock.scheduleAt(deadline, callback);
      if (early) callback();
      if (installCost) clock.advanceTo(clock.time + installCost, { deferCallbacks: true });
      return cancel;
    } };
  const f = bearer({ clock: port }); installCost = 60000;
  assert.throws(() => f.auth.exchangeBearer(f.alpha), error('unauthorized'));
  assert.equal(f.auth.inspect().activeSessions, 0); installCost = 0; early = true;
  assert.throws(() => f.auth.exchangeBearer(f.beta), error('unavailable'));
  assert.equal((await f.auth.dispose()).status, 'failed');
  assert.equal(clock.pendingCount, 0);
});

test('本机令牌返回实际剩余期限，计时器安装耗时不会虚增期限', async t => {
  const clock = new FakeClock();
  const port = { nowMonoMs: () => clock.nowMonoMs(), waitUntil: clock.waitUntil.bind(clock),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const cancel = clock.scheduleAt(deadline, callback); clock.advanceTo(clock.time + 30000, { deferCallbacks: true }); return cancel;
    } };
  const { auth } = local({ clock: port }); t.after(() => auth.dispose());
  assert.equal(auth.issueLocalToken().expiresInMs, 30000);
});

test('本机令牌安装回调若提前触发故障，不能在服务已关闭后返回令牌', async () => {
  const clock = new FakeClock();
  const port = { nowMonoMs: () => clock.nowMonoMs(), waitUntil: clock.waitUntil.bind(clock),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => { const cancel = clock.scheduleAt(deadline, callback); callback(); return cancel; } };
  const { auth } = local({ clock: port });
  assert.throws(() => auth.issueLocalToken(), error('unavailable'));
  assert.equal(auth.inspect().pendingLocalToken, false); assert.equal((await auth.dispose()).status, 'failed');
  assert.equal(clock.pendingCount, 0);
});

test('时钟采样中的同步撤销或关闭不能让同一次权限检查继续授权', async () => {
  for (const kind of ['revoke', 'dispose', 'logout']) {
    for (const check of ['role', 'csrf', 'subscribe', 'describe', 'commit']) {
      const clock = new FakeClock();
      /** @type {(()=>void)|null} */ let hook = null;
      const port = { nowMonoMs: () => { const current = hook; hook = null; current?.(); return clock.nowMonoMs(); },
        scheduleAt: clock.scheduleAt.bind(clock), waitUntil: clock.waitUntil.bind(clock) };
      const { auth } = local({ clock: port }), session = auth.exchangeLocalToken(auth.issueLocalToken().token);
      let notified = 0;
      auth.subscribe(session.identity, () => { notified++; });
      hook = () => { if (kind === 'revoke') auth.revokePrincipal('local'); else if (kind === 'dispose') void auth.dispose(); else auth.logout(session.identity); };
      const invoke = () => {
        if (check === 'commit') return auth.withCurrentSession(session.identity, () => true);
        if (check === 'role') return auth.requireRole(session.identity, 'player', 'A');
        if (check === 'csrf') return auth.requireCsrf(session.identity, session.csrfToken);
        if (check === 'subscribe') return auth.subscribe(session.identity, () => { throw Error('late subscriber'); });
        return auth.describe(session.identity);
      };
      assert.throws(invoke, error(kind === 'dispose' ? 'unavailable' : 'unauthorized'), kind + '/' + check);
      assert.equal(notified, 1); assert.equal(auth.inspect().activeSessions, 0); assert.equal(clock.pendingCount, 0);
      await auth.dispose();
    }
  }
});

test('旧会话到期监听中重入兑换，同一本机令牌仍只建立一个会话', async t => {
  const { auth, clock } = local(); t.after(() => auth.dispose());
  const old = auth.exchangeLocalToken(auth.issueLocalToken().token);
  /** @type {string|null} */ let token = null;
  /** @type {unknown} */ let nested = null, nestedError = null;
  auth.subscribe(old.identity, () => { try { nested = auth.exchangeLocalToken(token); } catch (value) { nestedError = value; } });
  clock.advanceTo(50000); token = auth.issueLocalToken().token;
  clock.advanceTo(60000, { deferCallbacks: true });
  const accepted = auth.exchangeLocalToken(token);
  assert.equal(nested, null); assert.ok(error('unauthorized')(nestedError));
  assert.equal(auth.inspect().activeSessions, 1); assert.equal(auth.authenticate(accepted.token), accepted.identity);
  assert.throws(() => auth.exchangeLocalToken(token), error('unauthorized')); assert.equal(clock.pendingCount, 1);
});

test('兑换期间签发替换令牌不会被旧兑换清除；旧兑换必须回滚新建会话', async t => {
  const { auth, clock } = local(); t.after(() => auth.dispose());
  const old = auth.exchangeLocalToken(auth.issueLocalToken().token);
  /** @type {{token:string}|null} */ let replacement = null;
  auth.subscribe(old.identity, () => { replacement = auth.issueLocalToken(); });
  clock.advanceTo(50000); const token = auth.issueLocalToken().token;
  clock.advanceTo(60000, { deferCallbacks: true });
  assert.throws(() => auth.exchangeLocalToken(token), error('unauthorized'));
  assert.ok(replacement); assert.equal(auth.inspect().activeSessions, 0);
  const accepted = auth.exchangeLocalToken(/** @type {{token:string}} */ (replacement).token);
  assert.equal(auth.authenticate(accepted.token), accepted.identity); assert.equal(clock.pendingCount, 1);
});

test('过期通知中撤销待登录主体，不遗留不可用会话或占用容量', async t => {
  const f = bearer(); t.after(() => f.auth.dispose());
  const a = f.auth.exchangeBearer(f.alpha);
  f.auth.subscribe(a.identity, () => f.auth.revokePrincipal('beta'));
  f.clock.advanceTo(60000, { deferCallbacks: true });
  assert.throws(() => f.auth.exchangeBearer(f.beta), error('unauthorized'));
  assert.equal(f.auth.inspect().activeSessions, 0); assert.equal(f.clock.pendingCount, 0);
});


test('故障通知重入关闭，冻结结果与实际清空后的会话数一致', async () => {
  const clock = new FakeClock(); let broken = false;
  const port = { nowMonoMs: () => { if (broken) throw Error('private'); return clock.nowMonoMs(); },
    scheduleAt: clock.scheduleAt.bind(clock), waitUntil: clock.waitUntil.bind(clock) };
  const f = bearer({ clock: port }), a = f.auth.exchangeBearer(f.alpha); f.auth.exchangeBearer(f.beta);
  /** @type {Promise<Readonly<{status:string,activeSessions:number}>>|null} */ let nested = null;
  f.auth.subscribe(a.identity, () => { nested = f.auth.dispose(); }); broken = true;
  assert.throws(() => f.auth.requireRole(a.identity, 'player', 'A'), error('unavailable'));
  assert.ok(nested); assert.equal(f.auth.dispose(), nested);
  assert.deepEqual(await nested, { status: 'failed', activeSessions: 0 });
  assert.equal(f.auth.inspect().activeSessions, 0); assert.equal(clock.pendingCount, 0);
});

test('签发最终采样期间撤销或替换令牌，不能返回已失效令牌且保留替换者', async () => {
  for (const mode of ['revoke', 'replace']) {
    const clock = new FakeClock(); let armed = false;
    /** @type {(()=>void)|null} */ let hook = null;
    /** @type {(()=>void)|null} */ let mutate = null;
    const port = { nowMonoMs: () => { const action = hook; hook = null; action?.(); return clock.nowMonoMs(); },
      waitUntil: clock.waitUntil.bind(clock), scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
        const cancel = clock.scheduleAt(deadline, callback);
        if (armed) { armed = false; hook = () => mutate?.(); }
        return cancel;
      } };
    const { auth } = local({ clock: port });
    /** @type {{token:string}|null} */ let replacement = null;
    mutate = () => { if (mode === 'revoke') auth.revokePrincipal('local'); else replacement = auth.issueLocalToken(); };
    armed = true;
    assert.throws(() => auth.issueLocalToken(), error('unauthorized'), mode);
    if (mode === 'replace') {
      assert.ok(replacement); assert.equal(auth.inspect().pendingLocalToken, true);
      const accepted = auth.exchangeLocalToken(/** @type {{token:string}} */ (replacement).token);
      assert.equal(auth.authenticate(accepted.token), accepted.identity);
    } else assert.equal(auth.inspect().pendingLocalToken, false);
    await auth.dispose(); assert.equal(clock.pendingCount, 0);
  }
});

test('计时器释放或安装重入续期，只保留最后所有者；旧回调不得提前使会话到期', async () => {
  for (const phase of ['release', 'install']) {
    const clock = new FakeClock(); let armed = false;
    /** @type {(()=>void)|null} */ let renew = null;
    const port = { nowMonoMs: () => clock.nowMonoMs(), waitUntil: clock.waitUntil.bind(clock),
      scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
        const cancel = clock.scheduleAt(deadline, callback);
        if (armed && phase === 'install') { armed = false; renew?.(); }
        return () => { cancel(); if (armed && phase === 'release') { armed = false; renew?.(); } };
      } };
    const { auth } = local({ clock: port }), session = auth.exchangeLocalToken(auth.issueLocalToken().token);
    renew = () => { clock.advanceTo(1000, { deferCallbacks: true }); auth.authenticate(session.token); };
    armed = true; auth.authenticate(session.token);
    assert.equal(clock.pendingCount, 1, phase);
    clock.advanceTo(60000);
    assert.equal(auth.requireRole(session.identity, 'player', 'A'), true, phase);
    clock.advanceTo(61000); assert.equal(auth.inspect().activeSessions, 0); assert.equal(clock.pendingCount, 0);
    assert.equal((await auth.dispose()).status, 'closed');
  }
});

test('清理旧令牌计时器时重入签发，不覆盖替换者或遗留丢失计时器', async () => {
  const clock = new FakeClock(); let armed = false;
  /** @type {(()=>void)|null} */ let replace = null;
  const port = { nowMonoMs: () => clock.nowMonoMs(), waitUntil: clock.waitUntil.bind(clock),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const cancel = clock.scheduleAt(deadline, callback);
      return () => { cancel(); if (armed) { armed = false; replace?.(); } };
    } };
  const { auth } = local({ clock: port }); auth.issueLocalToken();
  /** @type {{token:string}|null} */ let replacement = null;
  replace = () => { replacement = auth.issueLocalToken(); }; armed = true;
  assert.throws(() => auth.issueLocalToken(), error('unauthorized'));
  assert.ok(replacement); assert.equal(clock.pendingCount, 1);
  const session = auth.exchangeLocalToken(/** @type {{token:string}} */ (replacement).token);
  assert.equal(auth.authenticate(session.token), session.identity);
  assert.equal((await auth.dispose()).status, 'closed'); assert.equal(clock.pendingCount, 0);
});

test('旧令牌到期采样期间重入签发，旧到期回调不得清除新令牌', async () => {
  const clock = new FakeClock();
  /** @type {(()=>void)|null} */ let hook = null;
  const port = { nowMonoMs: () => { const action = hook; hook = null; action?.(); return clock.nowMonoMs(); },
    scheduleAt: clock.scheduleAt.bind(clock), waitUntil: clock.waitUntil.bind(clock) };
  const { auth } = local({ clock: port }); auth.issueLocalToken();
  /** @type {{token:string}|null} */ let replacement = null;
  hook = () => { replacement = auth.issueLocalToken(); };
  clock.advanceTo(60000);
  assert.ok(replacement); assert.equal(auth.inspect().pendingLocalToken, true); assert.equal(clock.pendingCount, 1);
  const session = auth.exchangeLocalToken(/** @type {{token:string}} */ (replacement).token);
  assert.equal(auth.authenticate(session.token), session.identity);
  await auth.dispose(); assert.equal(clock.pendingCount, 0);
});
