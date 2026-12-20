import test from 'node:test';
import { unavailableCapability } from './helpers/playerApplication.js';
import requirements from '../docs/requirements.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { FakeClock } from './helpers/fakeClock.js';
import { httpFixture, until } from './helpers/httpApplication.js';
import { createWebRequestJournal, webRequestFingerprint, RequestJournalError } from '../src/management/requestJournal.js';
/** @param {any} result @param {number} status @param {string} code */
function rejected(result, status, code) { assert.equal(result.status, status); assert.equal(result.body.ok, false); const published = /** @type {Record<string,string>} */ ({ invalidParameters: 'INVALID_ARGUMENT', unknownTool: 'INVALID_ARGUMENT', unknownIntent: 'INVALID_ARGUMENT',
    capabilityUnavailable: 'UNSUPPORTED_CAPABILITY', roleRequired: 'ROLE_REQUIRED', operationNotFound: 'OPERATION_NOT_FOUND', operationExpired: 'OPERATION_EXPIRED',
    cursorExpired: 'CURSOR_EXPIRED', invalidCursor: 'INVALID_CURSOR', sessionNotReady: 'SESSION_NOT_READY', requestConflict: 'REQUEST_CONFLICT' });
  assert.equal((result.body.result?.error ?? result.body.error).code, result.body.result ? published[code] : code); }

test('实际HTTP登录验证Origin、HttpOnly会话和CSRF；未登录只得公开登录资源', async t => {
  const f = await httpFixture(); t.after(f.close);
  assert.equal((await f.request('/')).status, 200);
  assert.match(String((await f.request('/')).headers['content-security-policy'] ?? ''), /frame-ancestors 'none'/);
  rejected(await f.request('/app.js'), 401, 'unauthorized');
  rejected(await f.request('/api/player/tools'), 401, 'unauthorized');
  const token = f.authorization.issueLocalToken().token;
  rejected(await f.request('/api/session', { body: { mode: 'localToken', token } }), 403, 'originRejected');
  rejected(await f.request('/api/session', { body: { mode: 'localToken', token }, headers: { origin: 'https://evil.example' } }), 403, 'originRejected');
  const accepted = await f.request('/api/session', { body: { mode: 'localToken', token }, headers: { origin: f.server.origin } });
  assert.equal(accepted.status, 200);
  const cookie = accepted.headers['set-cookie']?.[0]; assert.ok(cookie);
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/); assert.doesNotMatch(cookie, /Secure/);
  assert.equal(Object.hasOwn(accepted.body.session, 'token'), false);
  const headers = { origin: f.server.origin, cookie: cookie.split(';')[0] };
  rejected(await f.request('/api/player/call', { body: { requestId: 'connect', name: 'control_session', arguments: { intent: 'connect' } }, headers }), 403, 'forbidden');
  assert.equal(f.game.bots[0].connects, 0);
  assert.equal((await f.request('/api/session', { headers })).body.session.principal, 'local');
  rejected(await f.request('/api/session', { headers: { ...headers, origin: 'null' } }), 403, 'originRejected');
  rejected(await f.request('/api/player/call', { body: { requestId: 'connect', name: 'control_session', arguments: { intent: 'connect' } }, headers: { ...headers, 'x-craftbody-csrf': 'a'.repeat(43) } }), 403, 'forbidden');
  assert.equal(f.game.bots[0].connects, 0);
});

test('HTTP分发到同一真实玩家队列；同标识重放原受理回执、当前状态走查询', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const tools = await f.request('/api/player/tools', { headers: login.headers });
  assert.equal(tools.status, 200);
  const catalog = [...tools.body.tools]; let cursor = tools.body.nextCursor;
  for (let i = 0; cursor !== undefined && i < 24; i++) {
    const page = await f.request('/api/player/tools/after/' + encodeURIComponent(cursor), { headers: login.headers });
    assert.equal(page.status, 200); catalog.push(...page.body.tools); cursor = page.body.nextCursor;
  }
  assert.equal(cursor, undefined); assert.equal(catalog.length, 24);
  assert.equal(catalog.reduce((/** @type {number} */ count, /** @type {any} */ tool) => count + tool.inputSchema.oneOf.length, 0), 122);
  const args = { requestId: 'wait-1', name: 'wait_for', arguments: { intent: 'duration', durationMs: 50, timeoutMs: 100 } };
  const first = await f.request('/api/player/call', { body: args, headers: login.headers });
  const replay = await f.request('/api/player/call', { body: args, headers: login.headers });
  assert.equal(first.status, 200); assert.deepEqual(replay.body, first.body); assert.equal(f.game.bots[0].queue.inspect().retained, 1);
  assert.equal(f.executions, 1);
  const conflict = await f.request('/api/player/call', { body: { ...args, arguments: { ...args.arguments, durationMs: 51 } }, headers: login.headers });
  rejected(conflict, 409, 'conflict'); assert.equal(f.executions, 1);
  f.clock.advanceTo(50); await until(() => f.game.bots[0].queue.list()[0]?.status === 'succeeded');
  const status = await f.request('/api/player/call', { body: { requestId: 'status-1', name: 'inspect_operations', arguments: { intent: 'status', operationRef: first.body.result.operation.ref } }, headers: login.headers });
  assert.equal(status.body.result.data.operation.state, 'completed'); assert.deepEqual(status.body.result.data.operation.data, { waitedMs: 50 });
  const json = JSON.stringify(status.body);
  for (const key of ['private-A', 'sessionRef', 'authorizationScope', 'source', 'epoch', 'stateId']) assert.equal(json.includes(key), false, key);
});

test('管理操作独立白名单、重复连接不重发；开发配置脱敏且仅含获授权Bot', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const listed = await f.request('/api/management/operations', { headers: login.headers });
  assert.equal(listed.status, 200); assert.equal(listed.body.operations.length, 7);
  const call = (/** @type {string} */ requestId, /** @type {string} */ name, /** @type {unknown} */ args) =>
    f.request('/api/management/call', { body: { requestId, name, arguments: args }, headers: login.headers });
  const connected = await call('connection-1', 'bot.connect', { botName: 'A' });
  assert.equal(connected.status, 200); assert.equal(connected.body.result.accepted, true);
  assert.deepEqual((await call('connection-1', 'bot.connect', { botName: 'A' })).body, connected.body);
  assert.equal(f.game.bots[0].connects, 1);
  rejected(await call('connection-1', 'bot.disconnect', { botName: 'A' }), 409, 'conflict');
  assert.equal(f.game.bots[0].disconnects, 0);
  const bots = await call('list-1', 'bots.list', {}); assert.deepEqual(bots.body.result.bots.map((/** @type {any} */ bot) => bot.name), ['A']);
  rejected(await call('foreign-1', 'bot.status', { botName: 'B' }), 403, 'forbidden');
  const config = await call('config-1', 'configuration.read', {}), result = config.body.result;
  assert.equal(config.status, 200); assert.deepEqual(result.bots, [{ name: 'A', username: 'APlayer' }]);
  assert.equal(result.configuration.minecraft.gameVersion, '1.21.1'); assert.equal(result.configuration.control.maxInputDurationMs, 250);
  assert.equal(Object.hasOwn(result.configuration, 'authorization'), false);
  assert.equal(Object.hasOwn(result.configuration.storage, 'dataRoot'), false);
  assert.equal(Object.hasOwn(result.configuration.web.auth, 'localPrincipal'), false);
  rejected(await call('injected-1', 'queue.status', { botName: 'A', permissions: ['all'] }), 400, 'invalidParameters');
  rejected(await call('unlisted-1', 'process.exit', {}), 403, 'forbidden');
});

test('两个浏览器主体与两个Bot隔离；viewer、player、manager、developer无隐式继承', async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close);
  const a = await f.login('admin'), b = await f.login('player'), observer = await f.login('observer');
  const playerCall = (/** @type {any} */ login, /** @type {string} */ id, /** @type {string} */ name, /** @type {unknown} */ args) =>
    f.request('/api/player/call', { body: { requestId: id, name, arguments: args }, headers: login.headers });
  const [ar, br] = await Promise.all([playerCall(a, 'same-id', 'get_game_context', { intent: 'roles' }), playerCall(b, 'same-id', 'get_game_context', { intent: 'roles' })]);
  assert.deepEqual(ar.body.result.data.roles.map((/** @type {any} */ role) => role.name), ['A']);
  assert.deepEqual(br.body.result.data.roles.map((/** @type {any} */ role) => role.name), ['B']);
  const [as, bs] = await Promise.all([playerCall(a, 'health', 'get_game_context', { intent: 'survival' }), playerCall(b, 'health', 'get_game_context', { intent: 'survival' })]);
  assert.equal(as.body.result.data.survival.health, 17); assert.equal(bs.body.result.data.survival.health, 9);
  rejected(await playerCall(b, 'foreign', 'get_game_context', { intent: 'survival', roleRef: ar.body.result.data.roles[0].roleRef }), 422, 'roleRequired');
  rejected(await f.request('/api/player/tools', { headers: observer.headers }), 403, 'forbidden');
  assert.deepEqual((await f.request('/api/management/operations', { headers: b.headers })).body.operations, []);
  rejected(await f.request('/api/management/call', { body: { requestId: 'config', name: 'configuration.read', arguments: {} }, headers: b.headers }), 403, 'forbidden');
  assert.equal((await f.request('/api/session', { headers: observer.headers })).body.session.principal, 'observer');
  f.authorization.revokePrincipal('admin');
  rejected(await f.request('/api/session', { headers: a.headers }), 401, 'unauthorized');
  assert.equal((await playerCall(b, 'health-2', 'get_game_context', { intent: 'survival' })).body.result.data.survival.health, 9);
});

test('HTTP参数、UTF8、长度、截断、重复安全头和查询拒绝均不触发玩家执行', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const path = '/api/player/call', valid = { requestId: 'one', name: 'control_session', arguments: { intent: 'connect' } };
  rejected(await f.request(path, { body: { ...valid, authorizationScope: { permissions: ['all'] } }, headers: login.headers }), 400, 'invalidParameters');
  rejected(await f.request(path, { body: [valid], headers: login.headers }), 400, 'invalidParameters');
  rejected(await f.request(path, { bytes: Buffer.from('{"requestId":'), headers: login.headers }), 400, 'invalidJson');
  rejected(await f.request(path, { bytes: Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), headers: login.headers }), 400, 'invalidJson');
  rejected(await f.request(path, { bytes: Buffer.alloc(262145, 0x20), headers: login.headers }), 413, 'bodyTooLarge');
  rejected(await f.request(path, { body: valid, headers: { ...login.headers, 'content-type': 'text/plain' } }), 415, 'unsupportedBody');
  rejected(await f.request(path, { body: valid, headers: { ...login.headers, origin: [f.server.origin, f.server.origin] } }), 400, 'ambiguousHeader');
  rejected(await f.request(path, { body: valid, headers: { ...login.headers, cookie: login.cookie + '; ' + login.cookie } }), 400, 'ambiguousCookie');
  rejected(await f.request('/api/session?token=hidden', { headers: login.headers }), 400, 'unexpectedQuery');
  rejected(await f.request(path, { body: valid, headers: { ...login.headers, host: 'evil.example' } }), 403, 'untrustedOrigin');
  rejected(await f.request(path, { body: valid, headers: { ...login.headers, 'x-forwarded-host': new URL(f.server.origin).host } }), 403, 'untrustedOrigin');
  assert.equal(f.executions, 0); assert.equal(f.game.bots[0].connects, 0);
});

test('HTTP未启用能力返回可行动错误，不能用目录描述器代替真实能力', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const call = (/** @type {string} */ id, /** @type {string} */ name, /** @type {unknown} */ args) => f.request('/api/player/call', { body: { requestId: id, name, arguments: args }, headers: login.headers });
  const missing=unavailableCapability();
  rejected(await call('unimplemented',missing.name,{intent:missing.intent}),422,'capabilityUnavailable');
  rejected(await call('incomplete-book','write_content',{intent:'edit'}),400,'invalidParameters');
  rejected(await call('no-recipe','query_rules',{intent:'materials'}),400,'invalidParameters');
  const station=await call('fixed-rules','query_rules',{intent:'workstation',workstation:'furnace'});
  assert.equal(station.status,200);assert.equal(station.body.result.data.heat,'fuel');
  rejected(await call('unknown', 'get_game_context', { intent: 'internal_state' }), 400, 'unknownIntent');
  rejected(await call('engineering', 'configuration.read', {}), 400, 'unknownTool');
  const capabilities = await call('caps', 'get_game_context', { intent: 'capabilities' });
  assert.equal(capabilities.status, 200);
  const intents = capabilities.body.result.data.tools.flatMap((/** @type {any} */ tool) => tool.intents);
  assert.equal(intents.filter((/** @type {any} */ intent) => intent.implementation === 'implemented').length, requirements.initialSourceRelease.implementedIntents.length + requirements.unreleasedImplementedIntents.length);
  assert.equal(intents.filter((/** @type {any} */ intent) => intent.gameVerification === 'unverified').length, 122);
});

test('未知交付结果保留原请求且不重执行；迟到结果不能覆盖超时记录', async t => {
  const f = await httpFixture({ requestTimeoutMs: 100 }); t.after(f.close); const login = await f.login();
  /** @type {()=>void} */ let release = () => {};
  const gate = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { release = resolve; });
  f.setHold(() => gate);
  const args = { requestId: 'unknown-1', name: 'wait_for', arguments: { intent: 'duration', durationMs: 50, timeoutMs: 99 } };
  const pending = f.request('/api/player/call', { body: args, headers: login.headers });
  await until(() => f.executions === 1);
  f.clock.advanceTo(50); await until(() => f.game.bots[0].queue.list()[0]?.status === 'succeeded');
  f.clock.advanceTo(100);
  const outcome = await pending;
  assert.equal(outcome.status, 504); assert.equal(outcome.body.error.outcomeUnconfirmed, true);
  const repeat = await f.request('/api/player/call', { body: args, headers: login.headers });
  rejected(repeat, 503, 'requestTimeout'); assert.equal(repeat.body.error.outcomeUnconfirmed, true); assert.equal(f.executions, 1);
  release(); f.setHold(null);
  await until(() => f.game.bots[0].queue.list()[0]?.status === 'succeeded');
  const late = await f.request('/api/player/call', { body: args, headers: login.headers });
  assert.deepEqual(late.body, repeat.body); assert.equal(f.executions, 1);
});

test('实际未完整请求体按绝对期限关闭，不能靠零碎输入无限续期', async t => {
  const f = await httpFixture(); t.after(f.close);
  const socket = connect({ host: f.server.address.address, port: f.server.address.port });
  t.after(() => socket.destroy());
  /** @type {Buffer[]} */ const parts = [];
  const response = new Promise(/** @param {(text:string)=>void} resolve */ (resolve, reject) => {
    socket.on('data', bytes => parts.push(Buffer.from(bytes))); socket.once('error', reject);
    socket.once('end', () => resolve(Buffer.concat(parts).toString('utf8')));
  });
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write('POST /api/session HTTP/1.1\r\nHost: ' + new URL(f.server.origin).host + '\r\nOrigin: ' + f.server.origin + '\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{"');
  await until(() => [...f.clock.tasks.values()].some(task => task.deadline === 10000));
  f.clock.advanceTo(10000);
  assert.match(await response, /^HTTP\/1\.1 408 /);
  assert.equal(f.authorization.inspect().activeSessions, 0); assert.equal(f.executions, 0);
});

test('代理模式仅接受实际可信来源和一致HTTPS转发头，Cookie带Secure', async t => {
  const f = await httpFixture({ bearer: true, proxy: true }); t.after(f.close);
  const body = { mode: 'bearer', token: f.secrets.admin };
  rejected(await f.request('/api/session', { body, headers: { origin: f.server.origin } }), 403, 'untrustedProxy');
  rejected(await f.request('/api/session', { body, headers: { origin: f.server.origin, 'x-forwarded-host': 'craft.example', 'x-forwarded-proto': 'http' } }), 403, 'untrustedProxy');
  const login = await f.login();
  assert.match(login.response.headers['set-cookie']?.[0] ?? '', /__Host-CraftBodySession=/);
  assert.match(login.response.headers['set-cookie']?.[0] ?? '', /; Secure/);
  rejected(await f.request('/api/session', { headers: { ...login.headers, forwarded: 'proto=https;host=craft.example' } }), 403, 'untrustedProxy');
  assert.equal((await f.request('/api/session', { headers: login.headers })).status, 200);
});

test('登出取消该浏览器所有受理动作，重复关闭同一Promise且释放真实监听和计时器', async () => {
  const f = await httpFixture(), login = await f.login();
  const pending = await f.request('/api/player/call', { body: { requestId: 'held', name: 'wait_for', arguments: { intent: 'duration', durationMs: 500, timeoutMs: 900 } }, headers: login.headers });
  assert.equal(pending.status, 200); await until(() => f.game.bots[0].queue.list()[0]?.status === 'running');
  assert.equal((await f.request('/api/session/logout', { body: {}, headers: login.headers })).status, 200);
  await until(() => f.game.bots[0].queue.list()[0]?.status === 'cancelled');
  rejected(await f.request('/api/session', { headers: login.headers }), 401, 'unauthorized');
  const closed = f.server.dispose(); assert.equal(f.server.dispose(), closed);
  const result = await closed; assert.deepEqual(result, { status: 'closed', connections: 0, pendingRequests: 0 });
  await f.game.close(); assert.equal(f.clock.pendingCount, 0); assert.equal(f.server.inspect().browserSessions, 0);
});

test('请求日志有界、内容排序稳定、拒绝冲突；未知记录与结果都不被迟到响应改写', async () => {
  /** @type {string[]} */ const cancelled = [];
  const journal = createWebRequestJournal({ maxEntries: 2, maxBytes: 2048, maxResponseBytes: 1024, cancel: key => { cancelled.push(key); } });
  const key = webRequestFingerprint('POST', '/api/player/call', { b: 2, a: 1 });
  assert.equal(key, webRequestFingerprint('POST', '/api/player/call', { a: 1, b: 2 }));
  const a = journal.begin('a', key), again = journal.begin('a', key);
  assert.equal(a.fresh, true); assert.equal(again.fresh, false); assert.equal(a.done, again.done);
  assert.throws(() => journal.begin('a', 'f'.repeat(64)), value => value instanceof RequestJournalError && value.code === 'conflict');
  const b = journal.begin('b', key);
  assert.throws(() => journal.begin('c', key), value => value instanceof RequestJournalError && value.code === 'capacity');
  const input = { status: 200, body: { value: 1 } }; a.complete(input); input.body.value = 2;
  assert.equal((await a.done).body.value, 1); assert.equal(a.unknown(), false); assert.equal(cancelled.length, 0);
  assert.equal(b.unknown(), true); assert.equal((await b.done).body.ok, false);
  assert.equal(b.complete({ status: 200, body: { ok: true } }), false);
  assert.equal(journal.begin('b', key).done, b.done);
  const disposal = journal.dispose(); assert.equal(journal.dispose(), disposal);
  assert.equal((await disposal).pending, 0); assert.deepEqual(cancelled.sort(), ['a', 'b']);
});

test('无法投影或过大结果保留未知记录，不能再用原标识触发一次执行', async () => {
  const journal = createWebRequestJournal({ maxEntries: 2, maxBytes: 2048, maxResponseBytes: 1024, cancel: () => {} });
  const key = webRequestFingerprint('POST', '/api/player/call', {}), entry = journal.begin('large', key);
  entry.complete({ status: 200, body: { payload: 'x'.repeat(2000) } });
  const result = await entry.done;
  assert.equal(result.status, 503); assert.equal(/** @type {any} */ (result.body.error).outcomeUnconfirmed, true);
  assert.equal(journal.begin('large', key).fresh, false);
  const reentrant = journal.begin('closing', key);
  reentrant.signal.addEventListener('abort', () => { assert.equal(journal.inspect().closed, true); });
  await journal.dispose();
  assert.equal((await reentrant.done).status, 503); assert.equal(journal.inspect().pending, 0);
});

test('每个并发HTTP等待保持自己的绝对期限，重复请求到期不取消原执行', async t => {
  const f = await httpFixture({ requestTimeoutMs: 100 }); t.after(f.close); const login = await f.login();
  /** @type {()=>void} */ let release = () => {};
  const gate = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { release = resolve; });
  f.setHold(() => gate);
  const body = JSON.stringify({ requestId: 'joined', name: 'get_game_context', arguments: { intent: 'survival' } });
  const socket = connect({ host: f.server.address.address, port: f.server.address.port }); t.after(() => socket.destroy());
  /** @type {Buffer[]} */ const chunks = [];
  const first = new Promise(/** @param {(value:string)=>void} resolve */ (resolve, reject) => {
    socket.on('data', chunk => chunks.push(Buffer.from(chunk))); socket.once('error', reject);
    socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write('POST /api/player/call HTTP/1.1\r\nHost: ' + new URL(f.server.origin).host + '\r\nOrigin: ' + f.server.origin +
    '\r\nCookie: ' + login.cookie + '\r\nX-CraftBody-Csrf: ' + login.csrf + '\r\nContent-Type: application/json\r\nContent-Length: ' +
    Buffer.byteLength(body) + '\r\nConnection: close\r\n\r\n' + body.slice(0, 1));
  await until(() => [...f.clock.tasks.values()].some(task => task.deadline === 100));
  const bodyTimer = [...f.clock.tasks].find(([, task]) => task.deadline === 100)?.[0]; assert.ok(bodyTimer);
  f.clock.advanceTo(50, { deferCallbacks: true });
  const second = f.request('/api/player/call', { body: JSON.parse(body), headers: login.headers });
  await until(() => f.executions === 1);
  f.clock.advanceTo(90, { deferCallbacks: true }); socket.write(body.slice(1));
  await until(() => !f.clock.tasks.has(bodyTimer));
  f.clock.advanceTo(100);
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
  const firstAtDeadline = await Promise.race([first, new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000); })]);
  clearTimeout(timer); release(); f.setHold(null);
  const original = await second;
  const firstFinal = await first;
  assert.notEqual(firstAtDeadline, null);
  assert.match(firstFinal, /^HTTP\/1\.1 504 /);
  assert.equal(original.status, 200); assert.equal(original.body.result.data.survival.health, 17); assert.equal(f.executions, 1);
});

test('只读HTTP响应提交前仍检查本请求期限，认证续期耗时不允许迟到成功', async t => {
  class InstallClock extends FakeClock {
    cost = 0;
    /** @param {number} deadline @param {()=>void} callback */
    scheduleAt(deadline, callback) {
      const cancel = super.scheduleAt(deadline, callback), cost = this.cost; this.cost = 0;
      if (cost) this.advanceTo(this.time + cost, { deferCallbacks: true });
      return cancel;
    }
  }
  const clock = new InstallClock(), f = await httpFixture({ clock, requestTimeoutMs: 100 }); t.after(f.close);
  const login = await f.login(); clock.cost = 100;
  rejected(await f.request('/api/session', { headers: login.headers }), 504, 'requestTimeout');
  assert.equal(f.executions, 0);
});

test('请求体计时器释放失败保持服务失败原因，不能降级为普通超时或伪装关闭成功', async t => {
  class FailedBodyClock extends FakeClock {
    broken = false;
    /** @param {number} deadline @param {()=>void} callback */
    scheduleAt(deadline, callback) {
      const cancel = super.scheduleAt(deadline, callback);
      if (!this.broken || deadline !== 10000) return cancel;
      return () => { this.advanceTo(deadline, { deferCallbacks: true }); throw Error('body release private failure'); };
    }
  }
  const clock = new FailedBodyClock(), f = await httpFixture({ clock }); t.after(f.close); const login = await f.login();
  clock.broken = true;
  const result = await f.request('/api/player/call', { body: { requestId: 'release', name: 'control_session', arguments: { intent: 'connect' } }, headers: login.headers });
  rejected(result, 503, 'clockUnavailable');
  assert.equal(f.server.inspect().failed, true);
  assert.equal(f.game.bots[0].connects, 0);
  assert.equal((await f.server.dispose()).status, 'failed');
  assert.equal(clock.pendingCount, 1);
  clock.advanceTo(10000); assert.equal(clock.pendingCount, 0);
});

test('关闭计时安装同步到期后，返回句柄释放失败必须冻结为failed', async t => {
  class ReentrantClosingClock extends FakeClock {
    armed = false;
    /** @param {number} deadline @param {()=>void} callback */
    scheduleAt(deadline, callback) {
      const cancel = super.scheduleAt(deadline, callback);
      if (!this.armed) return cancel;
      this.armed = false;
      this.advanceTo(deadline, { deferCallbacks: true }); callback();
      return () => { throw Error('closing timer release failure'); };
    }
  }
  const clock = new ReentrantClosingClock(), f = await httpFixture({ clock });
  t.after(async () => { clock.advanceTo(clock.time); await f.close(); });
  clock.armed = true;
  const closing = f.server.dispose(); assert.equal(f.server.dispose(), closing);
  assert.equal((await closing).status, 'failed');
  assert.equal(f.server.inspect().failed, true);
});

test('只读轮询不占用写入日志，刷新沿用会话角色和原请求结果', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const roles = await f.request('/api/player/roles', { headers: login.headers });
  const role = roles.body.result.data.roles[0]; assert.equal(role.name, 'A');
  for (let i = 0; i < 140; i++) {
    const result = await f.request('/api/player/roles/' + role.roleRef + '/survival', { headers: login.headers });
    assert.equal(result.status, 200); assert.equal(result.body.result.data.survival.health, 17);
  }
  assert.equal((await f.request('/api/requests', { headers: login.headers })).body.requests.length, 0);
  assert.equal(f.game.bots[0].queue.inspect().retained, 0);
  const body = { requestId: 'refresh-1', name: 'wait_for', arguments: { intent: 'duration', durationMs: 10, timeoutMs: 100 } };
  const accepted = await f.request('/api/player/call', { body, headers: login.headers });
  assert.equal(accepted.status, 200);
  assert.equal((await f.request('/api/session', { headers: login.headers })).status, 200);
  assert.deepEqual((await f.request('/api/player/roles', { headers: login.headers })).body.result.data.roles, roles.body.result.data.roles);
  const recovered = await f.request('/api/requests/by-id/refresh-1', { headers: login.headers });
  assert.equal(recovered.body.request.state, 'completed'); assert.deepEqual(recovered.body.request.response.body, accepted.body);
  const listed = await f.request('/api/requests', { headers: login.headers });
  assert.deepEqual(listed.body.requests, [{ requestId: 'refresh-1', state: 'completed', status: 200, outcomeUnconfirmed: false, canAcknowledge: true }]);
  assert.equal(listed.body.nextCursor, null); assert.equal(f.game.bots[0].queue.inspect().retained, 1);
});

test('原请求只读恢复保留pending与未确认状态，其他浏览器会话不能读取', async t => {
  const f = await httpFixture({ bearer: true, requestTimeoutMs: 100 }); t.after(f.close);
  const a = await f.login(), b = await f.login('player');
  /** @type {()=>void} */ let release = () => {};
  const gate = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { release = resolve; }); f.setHold(() => gate);
  const request = f.request('/api/player/call', { body: { requestId: 'recover-unknown', name: 'get_game_context', arguments: { intent: 'survival' } }, headers: a.headers });
  await until(() => f.executions === 1);
  const pending = await f.request('/api/requests/by-id/recover-unknown', { headers: a.headers });
  assert.equal(pending.body.request.state, 'pending'); assert.equal(pending.body.request.response, null);
  rejected(await f.request('/api/requests/by-id/recover-unknown', { headers: b.headers }), 404, 'requestNotFound');
  assert.deepEqual((await f.request('/api/requests', { headers: b.headers })).body.requests, []);
  f.clock.advanceTo(100); rejected(await request, 504, 'requestTimeout');
  const recovered = await f.request('/api/requests/by-id/recover-unknown', { headers: a.headers });
  assert.equal(recovered.body.request.response.status, 503); assert.equal(recovered.body.request.response.body.error.outcomeUnconfirmed, true);
  release(); f.setHold(null);
  await until(() => f.server.inspect().pendingRequests === 0);
  assert.deepEqual((await f.request('/api/requests/by-id/recover-unknown', { headers: a.headers })).body, recovered.body);
  assert.equal(f.executions, 1);
});

test('只读路径显式拒绝写入、其他Bot、未知字段和越界槽位', async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close);
  const a = await f.login(), b = await f.login('player'), observer = await f.login('observer');
  const roleA = (await f.request('/api/player/roles', { headers: a.headers })).body.result.data.roles[0].roleRef;
  const roleB = (await f.request('/api/player/roles', { headers: b.headers })).body.result.data.roles[0].roleRef;
  rejected(await f.request('/api/player/roles', { headers: observer.headers }), 403, 'forbidden');
  rejected(await f.request('/api/player/roles/' + roleA + '/survival', { headers: b.headers }), 422, 'roleRequired');
  assert.equal((await f.request('/api/player/roles/' + roleB + '/inventory', { headers: b.headers })).status, 200);
  rejected(await f.request('/api/player/roles/' + roleA + '/connect', { headers: a.headers }), 404, 'notFound');
  rejected(await f.request('/api/player/roles/' + roleA + '/item/46', { headers: a.headers }), 404, 'notFound');
  rejected(await f.request('/api/player/roles/' + roleA + '/item/01', { headers: a.headers }), 404, 'notFound');
  rejected(await f.request('/api/player/roles/%2f/survival', { headers: a.headers }), 400, 'invalidParameters');
  rejected(await f.request('/api/management/bots/B/status', { headers: a.headers }), 403, 'forbidden');
  rejected(await f.request('/api/management/configuration', { headers: b.headers }), 403, 'forbidden');
  assert.equal((await f.request('/api/management/bots/A/queue', { headers: a.headers })).status, 200);
  assert.equal((await f.request('/api/management/configuration', { headers: a.headers })).status, 200);
  rejected(await f.request('/api/management/bots/A/connect', { headers: a.headers }), 404, 'notFound');
  rejected(await f.request('/api/requests/by-id/unknown', { headers: a.headers }), 404, 'requestNotFound');
  rejected(await f.request('/api/requests/after/unknown', { headers: a.headers }), 400, 'invalidRequest');
  assert.equal(f.game.bots[0].connects, 0); assert.equal(f.game.bots[1].connects, 0);
  assert.equal((await f.request('/api/requests', { headers: a.headers })).body.requests.length, 0);
});

test('日志恢复分页有界、稳定且不包含执行指纹或可变结果', async () => {
  const journal = createWebRequestJournal({ maxEntries: 130, maxBytes: 130 * 1024, cancel: () => {} });
  const fingerprint = webRequestFingerprint('POST', '/api/player/call', {});
  for (let i = 0; i < 130; i++) journal.begin('request-' + i, fingerprint).complete({ status: 200, body: { index: i } });
  const first = journal.list(); assert.equal(first.requests.length, 50); assert.equal(first.nextCursor, 'request-49');
  const second = journal.list({ after: first.nextCursor }); assert.equal(second.requests[0].requestId, 'request-50');
  const last = journal.list({ after: second.nextCursor }); assert.equal(last.requests.length, 30); assert.equal(last.nextCursor, null);
  const recovered = journal.lookup('request-2'); assert.equal(/** @type {any} */ (recovered?.response?.body).index, 2);
  assert.throws(() => { /** @type {any} */ (recovered).response.body.index = 3; }, TypeError);
  assert.equal(journal.lookup('missing'), null);
  assert.throws(() => journal.list({ after: 'missing' }), RequestJournalError);
  assert.throws(() => journal.list({ limit: 101 }), RequestJournalError);
  assert.throws(() => journal.lookup('../path'), RequestJournalError);
  assert.equal(JSON.stringify(first).includes(fingerprint), false);
  assert.equal(journal.inspect().retained, 130); await journal.dispose(); assert.throws(() => journal.lookup('request-2'), RequestJournalError);
});

test('请求标识拒绝浏览器会归一化的点段，保留a.b合法邻例与恢复', async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  for (const requestId of ['.', '..']) {
    rejected(await f.request('/api/player/call', { body: { requestId, name: 'control_session', arguments: { intent: 'connect' } }, headers: login.headers }), 400, 'invalidRequest');
  }
  assert.equal(f.game.bots[0].connects, 0);
  const accepted = await f.request('/api/player/call', { body: { requestId: 'a.b', name: 'control_session', arguments: { intent: 'connect' } }, headers: login.headers });
  assert.equal(accepted.status, 200); assert.equal(f.game.bots[0].connects, 1);
  const recovered = await f.request('/api/requests/by-id/a.b', { headers: login.headers });
  assert.deepEqual(recovered.body.request.response.body, accepted.body);
});

test('普通请求满额仍可中断当前动作，确认响应可释放容量且旧ID不能重放', async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close);
  const owner = await f.login(), other = await f.login('player');
  const submit = (/** @type {any} */ body) => f.request('/api/player/call', { headers: owner.headers, body });
  const active = await submit({ requestId: 'active', name: 'wait_for', arguments: { intent: 'duration', durationMs: 500 } });
  assert.equal(active.status, 200);
  const read = { requestId: 'read-0', name: 'query_rules', arguments: { intent: 'item', item: 'stone' } };
  for (let index = 0; index < 127; index++) assert.equal((await submit({ ...read, requestId: 'read-' + index })).status, 200);
  rejected(await submit({ ...read, requestId: 'overflow' }), 429, 'capacity');
  for(const intent of ['release_item','stop_motion']){
    const command={requestId:'inactive-'+intent,name:'control_operations',arguments:{intent}};
    const inactive=await submit(command);
    assert.equal(inactive.status,200);
    assert.equal(inactive.body.result.outcome,'not_applicable');
    assert.deepEqual((await submit(command)).body,inactive.body);
    assert.equal(f.game.bots[0].queue.list()[0].status,'running');
  }
  const stopped = await submit({ requestId: 'stop-active', name: 'control_operations', arguments: { intent: 'interrupt', operationRef: active.body.result.operation.ref } });
  assert.equal(stopped.status, 200);
  assert.deepEqual((await submit({ requestId: 'stop-active', name: 'control_operations', arguments: { intent: 'interrupt', operationRef: active.body.result.operation.ref } })).body, stopped.body);
  await until(() => f.game.bots[0].queue.inspect().active === null);
  assert.equal(f.game.bots[0].queue.list()[0].status, 'cancelled');
  const path = '/api/requests/by-id/read-0/acknowledge';
  rejected(await f.request(path, { headers: { ...owner.headers, 'x-craftbody-csrf': 'bad' }, body: {} }), 403, 'forbidden');
  assert.equal((await f.request(path, { headers: other.headers, body: {} })).body.released, false);
  assert.equal((await f.request(path, { headers: owner.headers, body: {} })).body.released, true);
  assert.equal((await f.request(path, { headers: owner.headers, body: {} })).body.released, false);
  rejected(await submit(read), 410, 'released');
  assert.equal((await submit({ ...read, requestId: 'after-release' })).status, 200);
});

test('请求确认隔离普通与停止额度，未知响应保留且确认ID数量有界', async () => {
  const journal = createWebRequestJournal({ cancel: () => {}, maxEntries: 1, maxBytes: 1024, controlEntries: 1, controlBytes: 1024 });
  const fingerprint = 'a'.repeat(64), response = { status: 200, body: { ok: true } };
  try {
    const pending = journal.begin('pending', fingerprint);
    assert.throws(() => journal.acknowledge('pending'), value => value instanceof RequestJournalError && value.code === 'unconfirmed');
    const stop = journal.begin('stop', fingerprint, { control: true }); stop.complete(response);
    assert.throws(() => journal.begin('regular-full', fingerprint), RequestJournalError);
    assert.throws(() => journal.begin('control-full', fingerprint, { control: true }), RequestJournalError);
    pending.unknown();
    assert.equal(journal.list().requests.find(item => item.requestId === 'pending')?.canAcknowledge, false);
    assert.throws(() => journal.acknowledge('pending'), value => value instanceof RequestJournalError && value.code === 'unconfirmed');
    for (let index = 0; index < 4096; index++) {
      const key = index === 0 ? 'stop' : 'stop-' + index;
      if (index > 0) journal.begin(key, fingerprint, { control: true }).complete(response);
      assert.equal(journal.acknowledge(key), true);
    }
    assert.throws(() => journal.begin('stop', fingerprint, { control: true }), value => value instanceof RequestJournalError && value.code === 'released');
    journal.begin('final-stop', fingerprint, { control: true }).complete(response);
    assert.throws(() => journal.acknowledge('final-stop'), value => value instanceof RequestJournalError && value.code === 'historyCapacity');
    assert.equal(journal.inspect().retained, 2);
  } finally { await journal.dispose(); }
});
