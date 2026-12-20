import test from 'node:test';
import assert from 'node:assert/strict';
import { httpFixture, until } from './helpers/httpApplication.js';
import { connect } from './helpers/webSocket.js';
import { createViewerState } from '../src/viewer/viewerState.js';

const scope = { sessionRef: 'fixture-A', epoch: 1, dimensionEpoch: 1, dimensionRef: 'minecraft:overworld', minY: -64, height: 384 };
const camera = { x: 0.5, y: 64, z: 0.5, yaw: 0, pitch: 0, eyeHeight: 1.62 };
/** @param {string} type @param {number} sequence @param {object} [data] */
const frame = (type, sequence, data = {}) => ({ schemaVersion: 1, streamRef: 'fixture-stream', sequence, type, ...data });
const initial = () => [
  frame('snapshotStart', 1, { snapshotRef: 'fixture-snapshot', resourceRevision: 'fixture-r1', scope, camera, inventory: null }),
  frame('snapshotEnd', 2, { snapshotRef: 'fixture-snapshot' })
];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=', 'base64');
/** @param {any} [options] */
function sourceFixture(options = {}) {
  /** @type {any[]} */ const streams = [];
  /** @type {any[]} */ const calls = [];
  /** @type {import('../src/contracts/viewer.js').ViewerSource} */
  const source = {
    async models(input) {
      calls.push({ kind: 'models', input });
      if (options.models) return options.models(input);
      return { revision: 'fixture-r1', models: [{ stateId: 0, model: { faces: [], occlusionMask: 0, cullGroup: null, layer: 'solid' } }],
        atlas: { url: '/api/viewer/bots/A/resources/fixture-r1/atlas.png', columns: 1, rows: 1 }, nextCursor: null };
    },
    async resource(input) { calls.push({ kind: 'resource', input }); if (input.revision !== 'fixture-r1') throw Error('internal resource path'); return { mimeType: 'image/png', bytes: png }; },
    async open({ signal }) {
      const queue = [...(options.frames ?? initial())];
      let ended = false, pending = /** @type {((result:IteratorResult<any>)=>void)|null} */ (null);
      const entry = { signal, pulls: 0, closes: 0, push(/** @type {any} */ value) { if (pending) { const resolve = pending; pending = null; resolve({ done: false, value }); } else queue.push(value); } };
      async function close() { if (ended) return; ended = true; entry.closes++; signal.removeEventListener('abort', close); pending?.({ done: true, value: undefined }); pending = null; }
      signal.addEventListener('abort', close, { once: true });
      if (signal.aborted) await close();
      const stream = { async next() { entry.pulls++; if (ended) return { done: true, value: undefined }; if (queue.length) return { done: false, value: queue.shift() }; return new Promise(/** @param {(result:IteratorResult<any>)=>void} resolve */ resolve => { pending = resolve; }); }, close };
      streams.push(entry);
      if (options.open) await options.open();
      return stream;
    }
  };
  return { source, streams, calls, viewerSource: (/** @type {string} */ name) => { calls.push({ kind: 'source', name }); return name === 'A' ? source : null; } };
}
/** @param {any} [options] */
async function fixture(options = {}) {
  const source = sourceFixture(options);
  const http = await httpFixture({ ...options, viewerSource: source.viewerSource,
    principals: options.principals ?? [{ name: 'local', roles: ['viewer'], botNames: ['A'], auth: { mode: 'localToken' } }] });
  return { ...http, ...source };
}
/** @param {Awaited<ReturnType<typeof httpFixture>>} f @param {any} login @param {any} [options] */
function watch(f, login, options = {}) {
  const client = connect(f, login, { path: '/api/viewer', protocol: 'craftbody.viewer.v1', ...options });
  if (options.ack !== false) client.ws.on('message', bytes => {
    const value = JSON.parse(bytes.toString()); client.ws.send(JSON.stringify({ schemaVersion: 1, type: 'ack', sequence: value.sequence }));
  });
  return client;
}

test('观看HTTP仅向有对应Bot权限的viewer提供模型与版本化PNG', { timeout: 10000 }, async t => {
  const f = await fixture(); t.after(f.close); const login = await f.login();
  assert.equal((await f.request('/api/viewer/bots/A/models')).status, 401);
  const models = await f.request('/api/viewer/bots/A/models', { headers: login.headers });
  assert.equal(models.status, 200); assert.equal(models.body.revision, 'fixture-r1'); assert.equal(models.body.models[0].stateId, 0);
  const image = await f.request(models.body.atlas.url, { headers: login.headers });
  assert.equal(image.status, 200); assert.equal(image.headers['content-type'], 'image/png'); assert.equal(image.headers['cache-control'], 'no-store');
  assert.equal((await f.request('/api/viewer/bots/B/models', { headers: login.headers })).status, 403);
  assert.equal(f.calls.some(value => value.name === 'B'), false);
  assert.equal((await f.request('/api/viewer/bots/A/resources/old/atlas.png', { headers: login.headers })).status, 503);
  assert.equal((await f.request('/api/viewer/bots/A/resources/../atlas.png', { headers: login.headers })).status, 404);
  assert.equal((await f.request('/api/player/call', { headers: login.headers, body: { requestId: 'viewer-write', name: 'wait_for', arguments: { intent: 'duration', durationMs: 1 } } })).status, 403);
  assert.equal(f.executions, 0);
});

test('真实观看WS交付连续快照和增量，关闭后来源与连接归零', { timeout: 10000 }, async t => {
  const f = await fixture(); t.after(f.close); const login = await f.login(), client = watch(f, login); t.after(() => client.ws.terminate());
  await client.opened; client.subscribe(); const state = createViewerState();
  assert.equal(state.accept(JSON.stringify(await client.next())).status, 'staging');
  assert.equal(state.accept(JSON.stringify(await client.next())).status, 'snapshot');
  f.streams[0].push(frame('update', 3, { scope, camera: { ...camera, x: 2 } }));
  state.accept(JSON.stringify(await client.next())); assert.equal(state.snapshot()?.camera?.x, 2);
  client.ws.send(JSON.stringify({ schemaVersion: 1, type: 'ping', nonce: 'keep-alive' }));
  client.ws.close(); await client.closed;
  await until(() => f.server.inspect().viewer?.connections === 0 && f.server.inspect().viewer?.tasks === 0);
  assert.equal(f.streams[0].closes, 1); assert.equal(f.streams[0].signal.aborted, true); assert.equal(f.executions, 0);
});

test('观看握手拒绝无身份、跨Origin、查询凭据和错误协议；player不继承viewer', { timeout: 10000 }, async t => {
  const f = await fixture(); t.after(f.close); const login = await f.login();
  for (const [who, options, status] of [[{}, {}, 401], [login, { headers: { origin: 'https://other.example' } }, 403],
    [login, { path: '/api/viewer?token=hidden' }, 404], [login, { protocol: 'craftbody.viewer.v2' }, 400],
    [login, { headers: { authorization: 'Bearer hidden' } }, 400]]) {
    const client = watch(f, who, options); t.after(() => client.ws.terminate()); await assert.rejects(client.opened, new RegExp('HTTP ' + status));
  }
  const deniedBot = watch(f, login); t.after(() => deniedBot.ws.terminate()); await deniedBot.opened; deniedBot.subscribe({ botName: 'B' });
  assert.equal((/** @type {any} */ (await deniedBot.closed)).code, 1006); assert.equal(f.streams.length, 0);
  const player = await httpFixture({ viewerSource: f.viewerSource }); t.after(player.close);
  const playerLogin = await player.login(), deniedRole = watch(player, playerLogin); t.after(() => deniedRole.ws.terminate());
  await assert.rejects(deniedRole.opened, /HTTP 403/);
  assert.equal((await player.request('/api/viewer/bots/A/models', { headers: playerLogin.headers })).status, 403);
});

test('观看上行拒绝写操作、重复字段、错误确认、重复订阅和二进制', { timeout: 10000 }, async t => {
  const f = await fixture(); t.after(f.close); const login = await f.login();
  for (const [payload, expected] of [
    ['{"schemaVersion":1,"type":"input","forward":1}', 1008],
    ['{"schemaVersion":1,"type":"ping","nonce":"a","n\\u006fnce":"b"}', 1008],
    [JSON.stringify({ schemaVersion: 1, type: 'ack', sequence: 100 }), 1008],
    [Buffer.from('{}'), 1003], ['x'.repeat(1025), 1009]
  ]) {
    const client = watch(f, login); t.after(() => client.ws.terminate()); await client.opened; client.ws.send(payload);
    assert.equal((/** @type {any} */ (await client.closed)).code, expected);
  }
  const duplicate = watch(f, login); t.after(() => duplicate.ws.terminate()); await duplicate.opened; duplicate.subscribe(); duplicate.subscribe();
  assert.equal((/** @type {any} */ (await duplicate.closed)).code, 1008); assert.equal(f.executions, 0);
});

test('未确认窗口限制来源拉取，确认释放后按顺序继续；恶意越界确认关闭', { timeout: 10000 }, async t => {
  const frames = [...initial(), ...Array.from({ length: 20 }, (_, index) => frame('update', index + 3, { scope }))];
  const f = await fixture({ frames }); t.after(f.close); const login = await f.login(), client = watch(f, login, { ack: false }); t.after(() => client.ws.terminate());
  await client.opened; client.subscribe(); for (let i = 1; i <= 8; i++) assert.equal((await client.next()).sequence, i);
  await until(() => f.streams[0].pulls === 9); assert.equal(client.messages.length, 0);
  client.ws.send(JSON.stringify({ schemaVersion: 1, type: 'ack', sequence: 8 }));
  for (let i = 9; i <= 16; i++) assert.equal((await client.next()).sequence, i);
  client.ws.send(JSON.stringify({ schemaVersion: 1, type: 'ack', sequence: 23 }));
  assert.equal((/** @type {any} */ (await client.closed)).code, 1008);
  await until(() => f.streams[0].closes === 1);
});

test('登出、撤权和延迟到期关闭观看，并丢弃迟到帧', { timeout: 10000 }, async t => {
  for (const mode of ['logout', 'revoke', 'expiry']) {
    const f = await fixture(); t.after(f.close); const login = await f.login(), client = watch(f, login); t.after(() => client.ws.terminate());
    await client.opened; client.subscribe(); await client.next(); await client.next();
    if (mode === 'logout') assert.equal((await f.request('/api/session/logout', { headers: login.headers, body: {} })).status, 200);
    else if (mode === 'revoke') f.authorization.revokePrincipal('local');
    else { f.clock.advanceTo(60000, { deferCallbacks: true }); f.streams[0].push(frame('update', 3, { scope })); }
    assert.equal((/** @type {any} */ (await client.closed)).code, 1006);
    await until(() => f.server.inspect().viewer?.tasks === 0);
    assert.equal(f.streams[0].closes, 1); assert.deepEqual(client.messages, []);
  }
});

test('来源尚在建立时撤权，迟到来源仍被关闭且不交付快照', { timeout: 10000 }, async t => {
  /** @type {()=>void} */ let ready = () => {};
  const opening = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { ready = resolve; });
  const f = await fixture({ open: () => opening }); t.after(f.close); const client = watch(f, await f.login()); t.after(() => client.ws.terminate());
  await client.opened; client.subscribe(); await until(() => f.streams.length === 1); f.authorization.revokePrincipal('local'); ready();
  await client.closed; await until(() => f.server.inspect().viewer?.tasks === 0);
  assert.deepEqual(client.messages, []); assert.equal(f.streams[0].closes, 1);
});

test('损坏帧与内部字段不会穿透观看协议，发送字节预算先于网络交付', { timeout: 10000 }, async t => {
  // 同一真实监听器上依次重新订阅。每次从新的快照开始，前一条流必须先完成回收。
  /** @type {any[]} */const frames=[];
  const f=await fixture({frames,web:{wsMaxBufferedBytes:1024}});t.after(f.close);
  const login=await f.login();
  async function subscribe(){
    const client=watch(f,login);t.after(()=>client.ws.terminate());
    await client.opened;client.subscribe();return client;
  }
  async function released(){
    await until(()=>f.server.inspect().viewer?.tasks===0&&f.server.inspect().viewer?.connections===0);
    assert.equal(f.streams.at(-1)?.closes,1);
  }
  for (const value of [frame('debug', 3, { sourcePath: 'private-source' }), frame('update', 4, { scope }),
    frame('update', 3, { scope, sourcePath: 'private-source' })]) {
    frames.splice(0,frames.length,...initial(),value);
    const client=await subscribe();
    const state=createViewerState();
    assert.equal(state.accept(JSON.stringify(await client.next())).status,'staging');
    assert.equal(state.accept(JSON.stringify(await client.next())).status,'snapshot');
    assert.equal((/** @type {any} */ (await client.closed)).code,1011);
    assert.equal(JSON.stringify(client.messages).includes('private-source'),false);
    await released();
  }
  const section = { x: 0, y: 4, z: 0, revision: 1, blockStates: Array(4096).fill(0), skyLight: null, blockLight: null };
  frames.splice(0,frames.length,initial()[0],frame('snapshotSection',2,{snapshotRef:'fixture-snapshot',section}));
  const client=await subscribe();await client.next();
  assert.equal((/** @type {any} */ (await client.closed)).code,1009);assert.deepEqual(client.messages,[]);
  await released();assert.equal(f.streams.length,4);
});

test('两个观看者隔离读取，连接额度关闭后释放，完整服务关闭回收来源', { timeout: 10000 }, async t => {
  const f = await fixture({ web: { wsMaxConnections: 2 } }); t.after(f.close); const login = await f.login();
  const clients = [watch(f, login), watch(f, login)]; for (const client of clients) { t.after(() => client.ws.terminate()); await client.opened; client.subscribe(); await client.next(); await client.next(); }
  const denied = watch(f, login); t.after(() => denied.ws.terminate()); await assert.rejects(denied.opened, /HTTP 429/);
  clients[0].ws.close(); await clients[0].closed; await until(() => f.server.inspect().viewer?.connections === 1);
  const replacement = watch(f, login); t.after(() => replacement.ws.terminate()); await replacement.opened; replacement.subscribe(); await replacement.next(); await replacement.next();
  assert.equal(f.streams.length, 3); assert.equal((await f.server.dispose()).status, 'closed');
  assert.equal(f.server.inspect().viewer?.connections, 0); assert.equal(f.server.inspect().viewer?.tasks, 0);
  assert.equal(f.streams.every(value => value.closes === 1), true);
});

test('HTTPS代理观看沿安全会话校验Host和转发协议', { timeout: 10000 }, async t => {
  const f = await fixture({ bearer: true, proxy: true, secrets: { admin: 'a'.repeat(32) },
    principals: [{ name: 'admin', roles: ['viewer'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:TEST_ADMIN' } }] }); t.after(f.close);
  const login = await f.login(), publicHost = new URL(f.server.origin).host;
  const target = /** @type {any} */ ({ server: { origin: 'http://' + f.server.address.address + ':' + f.server.address.port } });
  const client = watch(target, login, { headers: { origin: f.server.origin, host: publicHost, 'x-forwarded-host': publicHost, 'x-forwarded-proto': 'https' } }); t.after(() => client.ws.terminate());
  await client.opened; client.subscribe(); assert.equal((await client.next()).type, 'snapshotStart');
  const denied = watch(target, login, { headers: { origin: f.server.origin, host: publicHost, 'x-forwarded-host': publicHost, 'x-forwarded-proto': 'http' } }); t.after(() => denied.ws.terminate());
  await assert.rejects(denied.opened, /HTTP 403/);
});

test('HTTP来源迟到时重新核权，撤权会中止来源并遮蔽已生成数据', { timeout: 10000 }, async t => {
  /** @type {(value:any)=>void} */ let deliver = () => {};
  const pending = new Promise(resolve => { deliver = resolve; });
  const f = await fixture({ models: () => pending }); t.after(f.close); const login = await f.login();
  const request = f.request('/api/viewer/bots/A/models', { headers: login.headers });
  await until(() => f.calls.some(value => value.kind === 'models')); f.authorization.revokePrincipal('local');
  const invocation = f.calls.find(value => value.kind === 'models'); assert.equal(invocation.input.signal.aborted, true);
  deliver({ revision: 'secret-models' }); const response = await request;
  assert.equal(response.status, 401); assert.equal(response.text.includes('secret-models'), false);
});

test('HTTP拒绝跨Bot图集与未知模型字段，返回具体服务失败', { timeout: 10000 }, async t => {
  for (const extra of [{ atlas: { url: '/api/viewer/bots/B/resources/fixture-r1/atlas.png', columns: 1, rows: 1 } }, { debug: 'private-source' }]) {
    const normal = sourceFixture(); const page = await normal.source.models({ signal: new AbortController().signal });
    const f = await fixture({ models: async () => ({ ...page, ...extra }) }); t.after(f.close); const login = await f.login();
    const response = await f.request('/api/viewer/bots/A/models', { headers: login.headers });
    assert.equal(response.status, 503); assert.equal(response.text.includes('private-source'), false);
  }
});

test('HTTP保留有界共享模型引用，供后续分页恢复完整状态目录', { timeout: 10000 }, async t => {
  const source = sourceFixture(), page = await source.source.models({ signal: new AbortController().signal });
  const f = await fixture({ models: async () => ({ ...page, aliases: [{ stateId: 5, modelStateId: 0 }] }) }); t.after(f.close);
  const login = await f.login(), response = await f.request('/api/viewer/bots/A/models', { headers: login.headers });
  assert.equal(response.status, 200); assert.deepEqual(response.body.aliases, [{ stateId: 5, modelStateId: 0 }]);
});

test('HTTP仅提供同角色同素材版本的两张生物群系色表', { timeout: 10000 }, async t => {
  const source = sourceFixture(), page = await source.source.models({ signal: new AbortController().signal });
  const colormaps = { grass: '/api/viewer/bots/A/resources/fixture-r1/grass.png', foliage: '/api/viewer/bots/A/resources/fixture-r1/foliage.png' };
  const f = await fixture({ models: async () => ({ ...page, atlas: { ...page.atlas, colormaps } }) }); t.after(f.close);
  const login = await f.login(), response = await f.request('/api/viewer/bots/A/models', { headers: login.headers });
  assert.equal(response.status, 200); assert.deepEqual(response.body.atlas.colormaps, colormaps);
  for (const grass of ['/api/viewer/bots/B/resources/fixture-r1/grass.png', '/api/viewer/bots/A/resources/old/grass.png',
    '/api/viewer/bots/A/resources/fixture-r1/../grass.png']) {
    const other = await fixture({ models: async () => ({ ...page, atlas: { ...page.atlas, colormaps: { ...colormaps, grass } } }) }); t.after(other.close);
    const otherLogin = await other.login();
    assert.equal((await other.request('/api/viewer/bots/A/models', { headers: otherLogin.headers })).status, 503);
  }
});
