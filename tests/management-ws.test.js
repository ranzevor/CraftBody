import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { httpFixture, until } from './helpers/httpApplication.js';

import { connect } from './helpers/webSocket.js';

test('真实WS沿已登录HTTP身份打开同一application事件快照', { timeout: 10000 }, async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const client = connect(f, login); t.after(() => client.ws.terminate()); await client.opened;
  client.subscribe(); const initial = await client.next();
  assert.equal(initial.schemaVersion, 1); assert.equal(initial.type, 'snapshot');
  assert.deepEqual(initial.snapshot.roles.map((/** @type {any} */ value) => value.name), ['A']);
  assert.equal(typeof initial.cursor, 'string');
});

const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
/** @param {ReturnType<typeof connect>} client */
async function disconnect(client) { client.ws.close(); await client.closed; }

test('握手拒绝无身份、错误Origin、查询凭据、错误版本及无player权限；没有隐式角色继承', { timeout: 15000 }, async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close); const login = await f.login();
  for (const [who, options, status] of [
    [{}, {}, 401], [login, { headers: { origin: 'https://other.example' } }, 403],
    [login, { headers: { origin: 'null' } }, 403], [login, { path: '/api/events?token=hidden' }, 404],
    [login, { protocol: 'craftbody.events.v2' }, 400], [await f.login('observer'), {}, 403]
  ]) {
    const c = connect(f, who, options); t.after(() => c.ws.terminate()); await assert.rejects(c.opened, new RegExp('HTTP ' + status));
  }
  assert.equal(f.server.inspect().events?.connections, 0);
  for (const role of ['manager', 'developer']) {
    const other = await httpFixture({ bearer: true, principals: [{ name: 'admin', roles: [role], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:TEST_ADMIN' } }], secrets: { admin: 'a'.repeat(32) } }); t.after(other.close);
    const c = connect(other, await other.login()); t.after(() => c.ws.terminate()); await assert.rejects(c.opened, /HTTP 403/);
  }
});

test('HTTP动作与WS同一消费者：开始/终态一次、有序续接、取消连接不重发动作', { timeout: 10000 }, async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login(), c = connect(f, login); t.after(() => c.ws.terminate()); await c.opened; c.subscribe(); await c.next();
  const accepted = await f.request('/api/player/call', { headers: login.headers, body: { requestId: 'ws-action', name: 'wait_for', arguments: { intent: 'duration', durationMs: 10 } } });
  assert.equal(accepted.status, 200); const started = await c.next();
  assert.equal(started.type, 'event'); assert.equal(started.event.type, 'ACTION_STARTED'); assert.equal(started.event.data.operation.ref, accepted.body.result.operation.ref);
  await disconnect(c); f.clock.advanceTo(10); await flush();
  const resumed = connect(f, login); t.after(() => resumed.ws.terminate()); await resumed.opened; resumed.subscribe({ cursor: started.event.cursor });
  assert.equal((await resumed.next()).type, 'resumed'); const settled = await resumed.next();
  assert.equal(settled.event.type, 'ACTION_SETTLED'); assert.equal(settled.event.data.operation.state, 'completed'); assert.equal(f.executions, 1);
  assert.equal(f.game.bots[0].queue.list().length, 1);
  for (const key of ['sessionRef', 'epoch', 'sourceRef', 'private-A', 'requestRef']) assert.equal(JSON.stringify([started, settled]).includes(key), false);
});

test('保留时间边界返回真实快照；恢复游标重连后可继续，损坏游标拒绝', { timeout: 10000 }, async t => {
  const f = await httpFixture({ idleTimeoutMs: 120000, eventOptions: { retentionMs: 60000 } }); t.after(f.close); const login = await f.login();
  const c = connect(f, login); t.after(() => c.ws.terminate()); await c.opened; c.subscribe(); const first = await c.next(); await disconnect(c);
  f.clock.advanceTo(60000);
  const expired = connect(f, login); t.after(() => expired.ws.terminate()); await expired.opened; expired.subscribe({ cursor: first.cursor }); const recovery = await expired.next();
  assert.equal(recovery.type, 'recovery'); assert.equal(recovery.reason, 'cursorExpired'); assert.deepEqual(recovery.snapshot.roles.map((/** @type {any} */ value) => value.name), ['A']); await expired.closed;
  const resumed = connect(f, login); t.after(() => resumed.ws.terminate()); await resumed.opened; resumed.subscribe({ cursor: recovery.cursor }); assert.equal((await resumed.next()).type, 'resumed'); await disconnect(resumed);
  const corrupt = connect(f, login); t.after(() => corrupt.ws.terminate()); await corrupt.opened; corrupt.subscribe({ cursor: recovery.cursor.slice(0, -4) + 'AAAA' }); assert.equal((/** @type {any} */ (await corrupt.closed)).code, 1008);
});

test('跨主体、Bot与当前角色引用隔离；旧登录游标只能取得新身份快照', { timeout: 10000 }, async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close); const a = await f.login(), b = await f.login('player');
  const ca = connect(f, a); t.after(() => ca.ws.terminate()); await ca.opened; ca.subscribe(); const sa = await ca.next();
  const cb = connect(f, b); t.after(() => cb.ws.terminate()); await cb.opened; cb.subscribe({ botName: 'B', cursor: sa.cursor });
  const sb = await cb.next(); assert.equal(sb.type, 'recovery'); assert.equal(sb.reason, 'streamChanged'); assert.deepEqual(sb.snapshot.roles.map((/** @type {any} */ role) => role.name), ['B']); assert.notEqual(sa.snapshot.roles[0].roleRef, sb.snapshot.roles[0].roleRef); await cb.closed;
  const denied = connect(f, b); t.after(() => denied.ws.terminate()); await denied.opened; denied.subscribe(); assert.equal((/** @type {any} */ (await denied.closed)).code, 1006);
  assert.equal(ca.ws.readyState, WebSocket.OPEN);
});

test('登出/撤权与精确到期都真实断开连接，不交付已失效身份通知', { timeout: 12000 }, async t => {
  for (const mode of ['logout', 'revoke', 'expiry']) {
    const f = await httpFixture(); t.after(f.close); const login = await f.login(), c = connect(f, login); t.after(() => c.ws.terminate()); await c.opened; c.subscribe(); await c.next();
    if (mode === 'logout') assert.equal((await f.request('/api/session/logout', { headers: login.headers, body: {} })).status, 200);
    else if (mode === 'revoke') f.authorization.revokePrincipal('local');
    else f.clock.advanceTo(60000, { deferCallbacks: true });
    if (mode === 'expiry') f.game.bots[0].session.disconnect();
    assert.equal((/** @type {any} */ (await c.closed)).code, 1006); assert.equal(c.messages.length, 0);
    await until(() => f.server.inspect().events?.connections === 0 && f.server.inspect().events?.tasks === 0);
    assert.equal(f.server.inspect().events?.connections, 0);
  }
});

test('重复订阅、重复/转义字段、未知字段、CSRF、二进制和版本拒绝', { timeout: 10000 }, async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const base = { schemaVersion: 1, type: 'subscribe', csrfToken: login.csrf, botName: 'A' };
  for (const data of [JSON.stringify({ ...base, extra: true }), JSON.stringify({ ...base, schemaVersion: 2 }), JSON.stringify({ ...base, botName: ['A'] }),
    JSON.stringify({ ...base, csrfToken: 'x'.repeat(43) }), JSON.stringify(base).replace('"schemaVersion":1', '"schemaVersion":1,"schema\\u0056ersion":1')]) {
    const c = connect(f, login); t.after(() => c.ws.terminate()); await c.opened; c.ws.send(data); assert.ok([1008, 1006].includes((/** @type {any} */ (await c.closed)).code));
  }
  const binary = connect(f, login); t.after(() => binary.ws.terminate()); await binary.opened; binary.ws.send(Buffer.from('{}')); assert.equal((/** @type {any} */ (await binary.closed)).code, 1003);
  const duplicate = connect(f, login); t.after(() => duplicate.ws.terminate()); await duplicate.opened; duplicate.subscribe(); duplicate.subscribe(); assert.equal((/** @type {any} */ (await duplicate.closed)).code, 1008);
});

test('全局16连接预算跨身份共享，关闭释放配额；并发关闭归零', { timeout: 15000 }, async t => {
  const f = await httpFixture({ bearer: true }); t.after(f.close); const a = await f.login(), b = await f.login('player');
  const clients = Array.from({ length: 16 }, (_, i) => connect(f, i % 2 ? a : b)); for (const c of clients) t.after(() => c.ws.terminate()); await Promise.all(clients.map(c => c.opened));
  assert.equal(f.server.inspect().events?.connections, 16);
  const denied = connect(f, a); t.after(() => denied.ws.terminate()); await assert.rejects(denied.opened, /HTTP 429/);
  await disconnect(clients[0]); await until(() => f.server.inspect().events?.connections === 15);
  const replacement = connect(f, a); t.after(() => replacement.ws.terminate()); await replacement.opened;
  await Promise.all([...clients.slice(1), replacement].map(disconnect));
  await until(() => f.server.inspect().events?.connections === 0 && f.server.inspect().events?.tasks === 0);
  assert.equal(f.server.inspect().events?.connections, 0);
  assert.equal((await f.server.dispose()).status, 'closed'); assert.equal(f.server.inspect().events?.tasks, 0);
});

test('消息字节和碎片数量上限由真实WS帧解析执行', { timeout: 10000 }, async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const large = connect(f, login); t.after(() => large.ws.terminate()); await large.opened; large.ws.send('x'.repeat(262145)); assert.equal((/** @type {any} */ (await large.closed)).code, 1009);
  const fragmented = connect(f, login); t.after(() => fragmented.ws.terminate()); await fragmented.opened;
  for (let i = 0; i < 129; i++) fragmented.ws.send(' ', { fin: false }); fragmented.ws.send('{}', { fin: true });
  assert.equal((/** @type {any} */ (await fragmented.closed)).code, 1008);
});

test('慢消费者队列超限关闭可恢复，重连取得新快照不重发操作', { timeout: 10000 }, async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login(), c = connect(f, login); t.after(() => c.ws.terminate()); await c.opened; c.subscribe(); const first = await c.next();
  // 同一真实application订阅积压：发送泵在等待一次网络提交时不会无限拉取。
  for (let i = 0; i < 200; i++) f.game.bots[0].session.disconnect();
  assert.equal((/** @type {any} */ (await c.closed)).code, 1013);
  const resumed = connect(f, login); t.after(() => resumed.ws.terminate()); await resumed.opened; resumed.subscribe({ cursor: first.cursor }); const recovery = await resumed.next();
  assert.equal(recovery.type, 'recovery'); assert.equal(recovery.reason, 'bufferOverflow'); assert.equal(f.executions, 0); await resumed.closed;
});

test('准确262144字节合法消息及128碎片可用；协议错误帧与重复握手头拒绝', { timeout: 10000 }, async t => {
  const f = await httpFixture(); t.after(f.close); const login = await f.login();
  const payload = JSON.stringify({ schemaVersion: 1, type: 'subscribe', csrfToken: login.csrf, botName: 'A' });
  const exact = connect(f, login); t.after(() => exact.ws.terminate()); await exact.opened; exact.ws.send(payload + ' '.repeat(262144 - Buffer.byteLength(payload))); assert.equal((await exact.next()).type, 'snapshot'); await disconnect(exact);
  const fragments = connect(f, login); t.after(() => fragments.ws.terminate()); await fragments.opened;
  for (let i = 0; i < 127; i++) fragments.ws.send(' ', { fin: false }); fragments.ws.send(payload, { fin: true }); assert.equal((await fragments.next()).type, 'snapshot'); await disconnect(fragments);
  const unmasked = connect(f, login); t.after(() => unmasked.ws.terminate()); await unmasked.opened; unmasked.ws.send('{}', { mask: false }); assert.equal((/** @type {any} */ (await unmasked.closed)).code, 1002);
  const utf8 = connect(f, login); t.after(() => utf8.ws.terminate()); await utf8.opened; utf8.ws.send(Buffer.from([0xc0, 0xaf]), { binary: false }); assert.equal((/** @type {any} */ (await utf8.closed)).code, 1007);
  const duplicateHeader = connect(f, login, { headers: { origin: [f.server.origin, f.server.origin] } }); t.after(() => duplicateHeader.ws.terminate()); await assert.rejects(duplicateHeader.opened, /HTTP 400/);
});

test('发送字节预算在入队前生效，超限快照不部分泄漏或取消已有操作', { timeout: 10000 }, async t => {
  const f = await httpFixture({ web: { wsMaxBufferedBytes: 1024 }, maxRetained: 32 }); t.after(f.close); const login = await f.login();
  for (let i = 0; i < 8; i++) {
    const response = await f.request('/api/player/call', { headers: login.headers, body: { requestId: 'budget-' + i, name: 'wait_for', arguments: { intent: 'duration', durationMs: 1 } } }); assert.equal(response.status, 200);
    f.clock.advanceTo(i + 1); await flush();
  }
  const c = connect(f, login); t.after(() => c.ws.terminate()); await c.opened; c.subscribe(); assert.equal((/** @type {any} */ (await c.closed)).code, 1013); assert.deepEqual(c.messages, []);
  assert.equal(f.game.bots[0].queue.list().length, 8);
});

test('可信HTTPS代理入口沿安全会话打开事件流', { timeout: 10000 }, async t => {
  const f = await httpFixture({ bearer: true, proxy: true }); t.after(f.close); const login = await f.login();
  const target = /** @type {any} */ ({ server: { origin: 'http://' + f.server.address.address + ':' + f.server.address.port } });
  const c = connect(target, login, { headers: { origin: f.server.origin, host: new URL(f.server.origin).host, 'x-forwarded-host': new URL(f.server.origin).host, 'x-forwarded-proto': 'https' } });
  t.after(() => c.ws.terminate()); await c.opened; c.subscribe(); assert.equal((await c.next()).type, 'snapshot'); await disconnect(c);
  assert.equal((await f.request('/api/session', { headers: login.headers })).status, 200);
});

test('HTTPS代理事件入口拒绝缺失或不匹配的转发边界', { timeout: 10000 }, async t => {
  const f = await httpFixture({ bearer: true, proxy: true }); t.after(f.close); const login = await f.login();
  const target = /** @type {any} */ ({ server: { origin: 'http://' + f.server.address.address + ':' + f.server.address.port } });
  const publicHost = new URL(f.server.origin).host;
  for (const headers of [
    { origin: f.server.origin, host: publicHost },
    { origin: f.server.origin, host: publicHost, 'x-forwarded-host': publicHost, 'x-forwarded-proto': 'http' },
    { origin: f.server.origin, host: publicHost, 'x-forwarded-host': 'other.example', 'x-forwarded-proto': 'https' },
    { origin: f.server.origin, host: publicHost, forwarded: 'for=127.0.0.1', 'x-forwarded-host': publicHost, 'x-forwarded-proto': 'https' }
  ]) {
    const c = connect(target, login, { headers }); t.after(() => c.ws.terminate()); await assert.rejects(c.opened, /HTTP 403/);
  }
});
