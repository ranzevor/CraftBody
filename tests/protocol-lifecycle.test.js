import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createProtocolLifecycle, ProtocolLifecycleError, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { FakeClock } from './helpers/fakeClock.js';
import { positionReplyFixture } from './helpers/playerPosition.js';

/** @typedef {Parameters<typeof createProtocolLifecycle>[0]} LifecycleOptions */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} IncomingPacket */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').OutgoingPacket} OutgoingPacket */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').PacketStamp} PacketStamp */
/** @typedef {ReturnType<typeof createProtocolLifecycle>} Lifecycle */

const steveUuid = '5627dd98-e6be-3c21-b8a8-e92344183641';
const notchUuid = 'b50ad385-829d-3141-a216-7e7d7539ba7f';
/** @type {LifecycleOptions['clientSettings']} */
const clientSettings = Object.freeze({ locale: 'zh_cn', viewDistance: 12, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true });
/** @type {Set<Lifecycle>} */
const active = new Set();
afterEach(() => { for (const lifecycle of active) lifecycle.close('fixtureFinished'); active.clear(); });

/** @param {IncomingPacket['state']} state @param {string} name @param {Record<string,any>} [params] @returns {IncomingPacket} */
function packet(state, name, params = {}) {
  return Object.freeze({ state, direction: 'toClient', packetId: 0, metadata: Object.freeze({ size: 1 }), data: Object.freeze({ name, params }) });
}

function deferred() {
  /** @type {()=>void} */ let release = () => {};
  const promise = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { release = resolve; });
  return { promise, release };
}

/** @param {Promise<unknown>} promise @param {string|string[]} code */
function rejected(promise, code) {
  return assert.rejects(promise, error => error instanceof ProtocolLifecycleError && (Array.isArray(code) ? code.includes(error.code) : error.code === code));
}

/** @param {Partial<LifecycleOptions>} [overrides] */
function fixture(overrides = {}) {
  const controller = new AbortController();
  const clock = new FakeClock();
  let qualified = true;
  /** @type {Readonly<OutgoingPacket>[]} */ const sent = [];
  /** @type {{packet:Readonly<OutgoingPacket>,guard:()=>boolean,snapshot:ReturnType<Lifecycle['inspect']>}[]} */ const attempts = [];
  /** @type {{packet:IncomingPacket,stamp:PacketStamp}[]} */ const published = [];
  /** @type {Readonly<{configurationEpoch:number,initial:boolean}>[]} */ const configurations = [];
  /** @type {(number|null)[]} */ const thresholds = [];
  /** @type {Readonly<{batchSize:number,elapsedMs:number}>[]} */ const rates = [];
  /** @type {ProtocolLifecycleError[]} */ const errors = [];
  /** @type {string[]} */ const events = [];
  /** @param {Readonly<OutgoingPacket>} outgoing @param {()=>boolean} guard */
  function commit(outgoing, guard) {
    if (!guard()) throw new Error('发送资格已失效。');
    sent.push(structuredClone(outgoing));
    events.push('send:' + outgoing.name);
  }
  const username = overrides.username ?? 'Steve';
  const lifecycle = createProtocolLifecycle({
    signal: overrides.signal ?? controller.signal,
    clock: overrides.clock ?? clock,
    endpoint: overrides.endpoint ?? { host: 'mc.example.test', port: 25565 },
    username,
    clientSettings: overrides.clientSettings ?? { ...clientSettings },
    isCurrent: () => qualified && (overrides.isCurrent ? overrides.isCurrent() : true),
    sendPacket: (outgoing, guard) => {
      attempts.push({ packet: outgoing, guard, snapshot: lifecycle.inspect() });
      return overrides.sendPacket ? overrides.sendPacket(outgoing, guard) : commit(outgoing, guard);
    },
    setCompressionThreshold: threshold => {
      thresholds.push(threshold);
      return overrides.setCompressionThreshold ? overrides.setCompressionThreshold(threshold) : true;
    },
    onConfiguration: event => {
      configurations.push(event);
      events.push('configure:' + event.configurationEpoch);
      return overrides.onConfiguration?.(event);
    },
    onPacket: async (incoming, stamp) => {
      published.push({ packet: incoming, stamp });
      events.push('reduce:' + incoming.data.name);
      const reply=incoming.data.name==='position'?positionReplyFixture(incoming.data.params,stamp.isCurrent):undefined;
      const reduced=await overrides.onPacket?.(incoming,stamp);
      return reduced===undefined?reply:reduced;
    },
    getChunkRate: details => {
      rates.push(details);
      return overrides.getChunkRate ? overrides.getChunkRate(details) : 8;
    },
    onError: error => { errors.push(error); return overrides.onError?.(error); },
  });
  active.add(lifecycle);
  return { lifecycle, controller, clock, username, sent, attempts, published, configurations, thresholds, rates, errors, events, commit,
    /** @param {boolean} value */ setCurrent(value) { qualified = value; } };
}

/** @param {ReturnType<typeof fixture>} f @param {Record<string,any>} [change] */
function success(f, change = {}) { return f.lifecycle.receive(packet('login', 'success', { username: f.username, uuid: steveUuid, properties: [], ...change })); }
/** @param {ReturnType<typeof fixture>} f */
async function configuration(f) { await f.lifecycle.start(); await success(f); }
/** @param {ReturnType<typeof fixture>} f */
async function play(f) { await configuration(f); await f.lifecycle.receive(packet('configuration', 'finish_configuration')); }

const flush = async () => { for (let index = 0; index < 12; index += 1) await Promise.resolve(); };

test('Java离线UUID以独立已知常量核验，名称范围和大小写保留', () => {
  assert.equal(offlinePlayerUuid('Steve'), steveUuid);
  assert.equal(offlinePlayerUuid('Notch'), notchUuid);
  assert.notEqual(offlinePlayerUuid('steve'), steveUuid);
  for (const name of ['', 'ab', 'a'.repeat(17), 'a b', '玩家名', 'abc-', 'abc\n']) assert.throws(() => offlinePlayerUuid(name), TypeError);
});

test('握手和登录起始仅发送固定Java767字段，身份端点与设置为构造快照', async () => {
  const endpoint = { host: 'mc.example.test', port: 25565 };
  const settings = { ...clientSettings };
  const f = fixture({ endpoint, clientSettings: settings });
  endpoint.host = 'changed.example.test'; endpoint.port = 1; settings.locale = 'en_us'; settings.viewDistance = 1;
  await f.lifecycle.start();
  assert.deepEqual(f.sent, [
    { state: 'handshaking', name: 'set_protocol', params: { protocolVersion: 767, serverHost: 'mc.example.test', serverPort: 25565, nextState: 2 } },
    { state: 'login', name: 'login_start', params: { username: 'Steve', playerUUID: steveUuid } },
  ]);
  assert.equal(f.lifecycle.inspect().incomingState, 'login');
  assert.equal(f.lifecycle.inspect().outgoingState, 'login');
  await success(f);
  assert.deepEqual(f.sent.at(-1), { state: 'configuration', name: 'settings', params: clientSettings });
  assert.ok(f.attempts.every(item => Object.isFrozen(item.packet)));
});

test('客户端设置拒绝缺项、额外项、访问器与越界而不调用getter', () => {
  let calls = 0;
  const accessor = { ...clientSettings };
  Object.defineProperty(accessor, 'locale', { get: () => { calls += 1; return 'zh_cn'; } });
  const proxy = new Proxy({ ...clientSettings }, {
    getPrototypeOf() { calls += 1; return Object.prototype; },
    ownKeys(target) { calls += 1; return Reflect.ownKeys(target); },
  });
  const missing = /** @type {any} */ ({ ...clientSettings }); delete missing.locale;
  for (const settings of [missing, { ...clientSettings, extra: true }, accessor, proxy,
    { ...clientSettings, viewDistance: 0 }, { ...clientSettings, viewDistance: 33 },
    { ...clientSettings, chatFlags: 3 }, { ...clientSettings, skinParts: 256 },
    { ...clientSettings, mainHand: 2 }, { ...clientSettings, locale: 'a'.repeat(17) },
    { ...clientSettings, chatColors: 1 },
  ]) assert.throws(() => fixture({ clientSettings: /** @type {any} */ (settings) }), TypeError);
  assert.equal(calls, 0);
  for (const endpoint of [{ host: ' mc.test', port: 25565 }, { host: 'a'.repeat(256), port: 25565 }, { host: 'mc.test', port: 0 }, { host: 'mc.test', port: 65536 }]) assert.throws(() => fixture({ endpoint }), TypeError);
  let endpointCalls = 0;
  const hostAccessor = { port: 25565 };
  Object.defineProperty(hostAccessor, 'host', { enumerable: true, get: () => { endpointCalls += 1; return 'mc.test'; } });
  const portAccessor = { host: 'mc.test' };
  Object.defineProperty(portAccessor, 'port', { enumerable: true, get: () => { endpointCalls += 1; return 25565; } });
  const endpointProxy = new Proxy({ host: 'mc.test', port: 25565 }, {
    get(target, key, receiver) { endpointCalls += 1; return Reflect.get(target, key, receiver); },
    getPrototypeOf() { endpointCalls += 1; return Object.prototype; },
    ownKeys(target) { endpointCalls += 1; return Reflect.ownKeys(target); },
  });
  for (const endpoint of [hostAccessor, portAccessor, endpointProxy]) assert.throws(() => fixture({ endpoint: /** @type {any} */ (endpoint) }), TypeError);
  assert.equal(endpointCalls, 0);
});

test('重复start拒绝且不发送第二次握手，不使已开始实例终止', async () => {
  const f = fixture(); await f.lifecycle.start();
  await rejected(f.lifecycle.start(), 'alreadyStarted');
  assert.equal(f.sent.length, 2); assert.equal(f.lifecycle.inspect().terminal, null);
  await success(f); assert.equal(f.lifecycle.inspect().incomingState, 'configuration');
});

test('登录成功先归约和同步阻断，再在登录发送ACK并进入配置发送设置', async () => {
  /** @type {ReturnType<typeof fixture>} */ let f;
  /** @type {ReturnType<Lifecycle['inspect']>[]} */ const snapshots = [];
  f = fixture({ onConfiguration: event => {
    snapshots.push(f.lifecycle.inspect());
    assert.equal(event.initial, true); assert.equal(Object.isFrozen(event), true);
    assert.equal(f.published.at(-1)?.stamp.isCurrent(), false);
  } });
  await f.lifecycle.start(); f.events.length = 0;
  await success(f, { uuid: notchUuid });
  assert.deepEqual(f.events, ['reduce:success', 'configure:1', 'send:login_acknowledged', 'send:settings']);
  assert.equal(snapshots[0].incomingState, 'login'); assert.equal(snapshots[0].outgoingState, 'login');
  const ack = f.attempts.find(item => item.packet.name === 'login_acknowledged');
  assert.ok(ack); assert.equal(ack.snapshot.incomingState, 'configuration'); assert.equal(ack.snapshot.outgoingState, 'login');
  assert.deepEqual(ack.packet, { state: 'login', name: 'login_acknowledged', params: {} });
  assert.equal(f.lifecycle.inspect().configurationEpoch, 1);
  assert.equal(f.lifecycle.inspect().incomingState, 'configuration'); assert.equal(f.lifecycle.inspect().outgoingState, 'configuration');
});

test('配置完成先领域归约，以配置状态发送完成ACK后才切换发送play', async () => {
  const f = fixture(); await configuration(f); f.events.length = 0;
  await f.lifecycle.receive(packet('configuration', 'finish_configuration'));
  assert.deepEqual(f.events, ['reduce:finish_configuration', 'send:finish_configuration']);
  const ack = f.attempts.at(-1); assert.ok(ack);
  assert.equal(ack.snapshot.incomingState, 'play'); assert.equal(ack.snapshot.outgoingState, 'configuration');
  assert.deepEqual(ack.packet, { state: 'configuration', name: 'finish_configuration', params: {} });
  assert.equal(f.lifecycle.inspect().incomingState, 'play'); assert.equal(f.lifecycle.inspect().outgoingState, 'play');
});

test('配置重入同步阻断旧游戏资格，play ACK与空known packs回复各按状态发送', async () => {
  let gameQualified = false;
  /** @type {ReturnType<typeof fixture>} */ let f;
  f = fixture({ onConfiguration: event => {
    gameQualified = false;
    if (!event.initial) assert.equal(f.lifecycle.inspect().incomingState, 'play');
  }, sendPacket: (outgoing, guard) => {
    if (outgoing.name === 'configuration_acknowledged') assert.equal(gameQualified, false);
    f.commit(outgoing, guard);
  } });
  await play(f); gameQualified = true;
  await f.lifecycle.receive(packet('play', 'block_change', { location: { x: 1, y: 64, z: 1 }, type: 1 }));
  const previous = f.published.at(-1)?.stamp; assert.ok(previous); assert.equal(previous.isCurrent(), true);
  f.events.length = 0;
  await f.lifecycle.receive(packet('play', 'start_configuration'));
  assert.equal(previous.isCurrent(), false);
  assert.deepEqual(f.events, ['configure:2', 'send:configuration_acknowledged', 'send:settings']);
  assert.deepEqual(f.configurations, [{ configurationEpoch: 1, initial: true }, { configurationEpoch: 2, initial: false }]);
  const ack = f.attempts.find(item => item.packet.name === 'configuration_acknowledged'); assert.ok(ack);
  assert.equal(ack.packet.state, 'play'); assert.equal(ack.snapshot.incomingState, 'configuration'); assert.equal(ack.snapshot.outgoingState, 'play');
  await f.lifecycle.receive(packet('configuration', 'select_known_packs', { packs: [{ namespace: 'minecraft', id: 'core', version: '1.21.1' }] }));
  assert.deepEqual(f.sent.at(-1), { state: 'configuration', name: 'select_known_packs', params: { packs: [] } });
  await f.lifecycle.receive(packet('configuration', 'finish_configuration'));
  await f.lifecycle.receive(packet('play', 'start_configuration'));
  assert.equal(f.lifecycle.inspect().configurationEpoch, 3);
  assert.deepEqual(f.configurations.at(-1), { configurationEpoch: 3, initial: false });
});

test('配置与play保活完整回送signed64边界和超过Number精度的标识', async () => {
  const f = fixture(); await configuration(f);
  for (const state of /** @type {const} */ (['configuration', 'play'])) {
    if (state === 'play') await f.lifecycle.receive(packet('configuration', 'finish_configuration'));
    for (const keepAliveId of [-(1n << 63n), -1n, 9007199254740993n, (1n << 63n) - 1n]) {
      await f.lifecycle.receive(packet(state, 'keep_alive', { keepAliveId }));
      assert.deepEqual(f.sent.at(-1), { state, name: 'keep_alive', params: { keepAliveId } });
    }
  }
  assert.equal(f.published.some(item => item.packet.data.name === 'keep_alive'), false);
});

test('保活错型及超出signed64范围拒绝，错误终态只报告一次', async () => {
  for (const keepAliveId of [1, '1', 1n << 63n, -(1n << 63n) - 1n]) {
    const f = fixture(); await configuration(f); const count = f.sent.length;
    await rejected(f.lifecycle.receive(packet('configuration', 'keep_alive', { keepAliveId })), 'invalidKeepAlive');
    assert.equal(f.sent.length, count); assert.equal(f.errors.length, 1);
    await rejected(f.lifecycle.receive(packet('configuration', 'keep_alive', { keepAliveId: 1n })), 'closed');
    assert.equal(f.errors.length, 1);
  }
});

test('插件和Cookie给出明确负回复，配置及play的ping保留原id', async () => {
  const f = fixture(); await f.lifecycle.start();
  await f.lifecycle.receive(packet('login', 'login_plugin_request', { messageId: 37, channel: 'example:handshake', data: Buffer.from([1, 2]) }));
  assert.deepEqual(f.sent.at(-1), { state: 'login', name: 'login_plugin_response', params: { messageId: 37, data: undefined } });
  await f.lifecycle.receive(packet('login', 'cookie_request', { cookie: 'example:token' }));
  assert.deepEqual(f.sent.at(-1), { state: 'login', name: 'cookie_response', params: { key: 'example:token', value: undefined } });
  await success(f);
  for (const state of /** @type {const} */ (['configuration', 'play'])) {
    if (state === 'play') await f.lifecycle.receive(packet('configuration', 'finish_configuration'));
    await f.lifecycle.receive(packet(state, 'ping', { id: -2147483648 }));
    assert.deepEqual(f.sent.at(-1), { state, name: 'pong', params: { id: -2147483648 } });
    await f.lifecycle.receive(packet(state, 'cookie_request', { cookie: 'example:token' }));
    assert.deepEqual(f.sent.at(-1), { state, name: 'cookie_response', params: { key: 'example:token', value: undefined } });
  }
});

test('登录压缩同步切换，负阈值关闭压缩且不生成额外回复', async () => {
  const f = fixture(); await f.lifecycle.start();
  for (const threshold of [-2147483648, -1, 0, 256]) await f.lifecycle.receive(packet('login', 'compress', { threshold }));
  assert.deepEqual(f.thresholds, [null, null, 0, 256]); assert.equal(f.sent.length, 2); assert.equal(f.published.length, 0);
  for (const threshold of [-2147483649, 2147483648, 1.5, '256', NaN]) {
    const invalid = fixture(); await invalid.lifecycle.start();
    await rejected(invalid.lifecycle.receive(packet('login', 'compress', { threshold })), 'invalidCompression');
    assert.equal(invalid.thresholds.length, 0);
  }
});

test('消息流未同步返回true的压缩设置受控拒绝，异步拒绝被消费', async () => {
  const ports = [() => false, () => 1, () => undefined, () => 'true', () => Promise.resolve(true), () => Promise.reject(new Error('compression'))];
  for (const port of ports) {
    const f = fixture({ setCompressionThreshold: /** @type {any} */ (port) });
    await f.lifecycle.start();
    await rejected(f.lifecycle.receive(packet('login', 'compress', { threshold: 0 })), 'compressionRejected');
    assert.equal(f.errors.length, 1); assert.equal(f.sent.length, 2);
  }
  await flush();
});

test('错误身份、加密要求和未处理登录包拒绝，服务端UUID保留权威格式范围', async () => {
  for (const change of [{ username: 'Alex' }, { uuid: 'bad' }, { uuid: 1 }]) {
    const f = fixture(); await f.lifecycle.start(); await rejected(success(f, change), 'identityMismatch');
    assert.equal(f.configurations.length, 0); assert.equal(f.sent.length, 2);
  }
  const authoritative = fixture(); await authoritative.lifecycle.start(); await success(authoritative, { uuid: notchUuid.toUpperCase() });
  assert.equal(authoritative.published[0].packet.data.params.uuid, notchUuid.toUpperCase());
  const encrypted = fixture(); await encrypted.lifecycle.start();
  await rejected(encrypted.lifecycle.receive(packet('login', 'encryption_begin')), 'authenticationRequired');
  const unknown = fixture(); await unknown.lifecycle.start();
  await rejected(unknown.lifecycle.receive(packet('login', 'unexpected')), 'unexpectedLoginPacket');
  const cookie = fixture(); await cookie.lifecycle.start();
  await rejected(cookie.lifecycle.receive(packet('login', 'cookie_request', { cookie: 1 })), 'invalidCookie');
});

test('传送位置先完成领域归约再确认，领域改写params不能改变原确认编号', async t => {
  const entered = deferred(); const gate = deferred(); t.after(gate.release);
  const f = fixture({ onPacket: async incoming => {
    if (incoming.data.name === 'position') { incoming.data.params.teleportId = 999; entered.release(); await gate.promise; }
  } });
  await play(f); const count = f.sent.length; f.events.length = 0;
  const pending = f.lifecycle.receive(packet('play', 'position', { teleportId: 41, x: 1, y: 64, z: 2 }));
  await entered.promise; assert.equal(f.sent.length, count);
  gate.release(); await pending;
  assert.deepEqual(f.events, ['reduce:position', 'send:teleport_confirm', 'send:position_look']);
  assert.deepEqual(f.sent.at(-2), { state: 'play', name: 'teleport_confirm', params: { teleportId: 41 } });
  assert.deepEqual(f.sent.at(-1),{state:'play',name:'position_look',params:{x:1,y:64,z:2,yaw:0,pitch:0,onGround:false}});
});

test('同一协议快照可复用，活动归约、批次和终态均能即时读出', async () => {
  const entered=deferred(), release=deferred();
  const f=fixture({onPacket:async incoming=>{
    if(incoming.data.name==='chunk_batch_start'){entered.release();await release.promise;}
  }});
  const initial=f.lifecycle.inspect();
  assert.equal(initial,f.lifecycle.inspect());
  await play(f);
  const playState=f.lifecycle.inspect();
  assert.notEqual(initial,playState);
  assert.equal(playState.started,true);
  assert.equal(playState.busy,false);
  const starting=f.lifecycle.receive(packet('play','chunk_batch_start'));
  await entered.promise;
  const inside=f.lifecycle.inspect();
  try {
    assert.equal(inside.busy,true);
    assert.equal(inside.batchActive,true);
    assert.equal(inside,f.lifecycle.inspect());
    assert.equal(playState.batchActive,false);
  } finally {release.release();await starting;}
  const batch=f.lifecycle.inspect();
  assert.equal(batch.busy,false);assert.equal(batch.batchActive,true);
  assert.notEqual(inside,batch);
  await f.lifecycle.receive(packet('play','chunk_batch_finished',{batchSize:0}));
  assert.equal(f.lifecycle.inspect().batchActive,false);
  f.lifecycle.close('testFinished');
  const closed=f.lifecycle.inspect();assert.equal(closed.terminal?.reason,'testFinished');
  assert.equal(closed,f.lifecycle.inspect());assert.equal(batch.terminal,null);
});

test('区块批次按实际归约数量及单调耗时计算速率，领域改写不改变已核验批量', async () => {
  const f = fixture({ onPacket: incoming => {
    if (incoming.data.name === 'chunk_batch_finished') incoming.data.params.batchSize = 999;
  }, getChunkRate: details => { assert.equal(Object.isFrozen(details), true); return 3.14159; } });
  await play(f); f.clock.advanceTo(100);
  await f.lifecycle.receive(packet('play', 'chunk_batch_start'));
  await f.lifecycle.receive(packet('play', 'map_chunk', { x: 0, z: 0 }));
  await f.lifecycle.receive(packet('play', 'block_change', { location: { x: 0, y: 64, z: 0 }, type: 1 }));
  await f.lifecycle.receive(packet('play', 'map_chunk', { x: 1, z: 0 }));
  f.clock.advanceTo(375); f.events.length = 0;
  await f.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 2 }));
  assert.deepEqual(f.rates, [{ batchSize: 2, elapsedMs: 275 }]);
  assert.deepEqual(f.events, ['reduce:chunk_batch_finished', 'send:chunk_batch_received']);
  assert.deepEqual(f.sent.at(-1), { state: 'play', name: 'chunk_batch_received', params: { chunksPerTick: Math.fround(3.14159) } });
  assert.equal(f.lifecycle.inspect().batchActive, false);
});

test('区块批量缺失、重复起始、计数不符和负计数均拒绝，不产生确认', async () => {
  const missing = fixture(); await play(missing);
  await rejected(missing.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })), 'invalidChunkBatch');
  const nested = fixture(); await play(nested); await nested.lifecycle.receive(packet('play', 'chunk_batch_start'));
  await rejected(nested.lifecycle.receive(packet('play', 'chunk_batch_start')), 'nestedChunkBatch');
  for (const batchSize of [-1, 1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const f = fixture(); await play(f); await f.lifecycle.receive(packet('play', 'chunk_batch_start'));
    const count = f.published.length;
    await rejected(f.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize })), 'invalidChunkBatch');
    assert.equal(f.published.length, count); assert.equal(f.rates.length, 0);
    assert.equal(f.sent.some(item => item.name === 'chunk_batch_received'), false);
    assert.equal(f.lifecycle.inspect().batchActive, false);
  }
  const repeat = fixture(); await play(repeat); await repeat.lifecycle.receive(packet('play', 'chunk_batch_start'));
  await repeat.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 }));
  await rejected(repeat.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })), 'invalidChunkBatch');
  assert.equal(repeat.sent.filter(item => item.name === 'chunk_batch_received').length, 1);
});

test('区块速率以f32的0.01至64边界输出，错型、越界和异步速率受控拒绝', async () => {
  for (const rate of [0.01, 64, 64.000001]) {
    const f = fixture({ getChunkRate: () => rate }); await play(f);
    await f.lifecycle.receive(packet('play', 'chunk_batch_start'));
    await f.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 }));
    assert.deepEqual(f.sent.at(-1)?.params, { chunksPerTick: Math.fround(rate) });
  }
  const ports = [() => NaN, () => Infinity, () => -Infinity, () => 0, () => 0.009, () => 64.001, () => '8', () => Promise.resolve(8), () => Promise.reject(new Error('rate'))];
  for (const port of ports) {
    const f = fixture({ getChunkRate: /** @type {any} */ (port) }); await play(f);
    await f.lifecycle.receive(packet('play', 'chunk_batch_start'));
    await rejected(f.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })), 'invalidChunkRate');
    assert.equal(f.sent.some(item => item.name === 'chunk_batch_received'), false);
  }
  const thrown = fixture({ getChunkRate: () => { throw new Error('rate'); } }); await play(thrown);
  await thrown.lifecycle.receive(packet('play', 'chunk_batch_start'));
  await rejected(thrown.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })), 'chunkRateFailed');
  await flush();
});

test('配置重入清除区块批次，旧批次不能跨配置代次确认', async () => {
  const f = fixture(); await play(f); await f.lifecycle.receive(packet('play', 'chunk_batch_start'));
  await f.lifecycle.receive(packet('play', 'map_chunk', { x: 0, z: 0 }));
  await f.lifecycle.receive(packet('play', 'start_configuration'));
  assert.equal(f.lifecycle.inspect().batchActive, false);
  await f.lifecycle.receive(packet('configuration', 'finish_configuration'));
  await rejected(f.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 1 })), 'invalidChunkBatch');
  assert.equal(f.rates.length, 0);
});

test('每个阶段发送await后重验连接，迟到完成不能继续ACK、设置或阶段转换', async t => {
  const cases = [
    { name: 'set_protocol', prepare: 'none', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.start() },
    { name: 'login_start', prepare: 'none', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.start() },
    { name: 'login_acknowledged', prepare: 'login', trigger: /** @param {ReturnType<typeof fixture>} f */ f => success(f) },
    { name: 'settings', prepare: 'login', trigger: /** @param {ReturnType<typeof fixture>} f */ f => success(f) },
    { name: 'finish_configuration', prepare: 'configuration', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('configuration', 'finish_configuration')) },
    { name: 'configuration_acknowledged', prepare: 'play', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('play', 'start_configuration')) },
    { name: 'keep_alive', prepare: 'configuration', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('configuration', 'keep_alive', { keepAliveId: 9007199254740993n })) },
    { name: 'pong', prepare: 'play', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('play', 'ping', { id: 7 })) },
    { name: 'cookie_response', prepare: 'login', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('login', 'cookie_request', { cookie: 'example:token' })) },
    { name: 'login_plugin_response', prepare: 'login', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('login', 'login_plugin_request', { messageId: 7, channel: 'example:plugin', data: Buffer.alloc(0) })) },
    { name: 'teleport_confirm', prepare: 'play', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('play', 'position', { teleportId: 7 })) },
    { name: 'position_look', prepare: 'play', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('play', 'position', { teleportId: 7 })) },
    { name: 'chunk_batch_received', prepare: 'play', trigger: /** @param {ReturnType<typeof fixture>} f */ async f => { await f.lifecycle.receive(packet('play', 'chunk_batch_start')); await f.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })); } },
  ];
  for (const sample of cases) {
    const entered = deferred(); const gate = deferred(); t.after(gate.release);
    /** @type {ReturnType<typeof fixture>} */ let f;
    f = fixture({ sendPacket: (outgoing, guard) => {
      f.commit(outgoing, guard);
      if (outgoing.name === sample.name) { entered.release(); return gate.promise; }
    } });
    if (sample.prepare === 'login') await f.lifecycle.start();
    else if (sample.prepare === 'configuration') await configuration(f);
    else if (sample.prepare === 'play') await play(f);
    const pending = sample.trigger(f); const outcome = rejected(pending, 'staleConnection');
    await entered.promise; const count = f.sent.length;
    f.setCurrent(false); assert.equal(f.attempts.at(-1)?.guard(), false);
    gate.release(); await outcome;
    assert.equal(f.sent.length, count, sample.name); assert.equal(f.lifecycle.inspect().busy, false);
    assert.equal(f.lifecycle.inspect().terminal?.status, 'closed');
    f.lifecycle.close();
  }
});

test('领域归约每个await后重验连接，迟到登录、配置、位置及区块不得继续回复', async t => {
  const cases = [
    { name: 'success', prepare: 'login', state: 'login', params: { username: 'Steve', uuid: steveUuid, properties: [] } },
    { name: 'finish_configuration', prepare: 'configuration', state: 'configuration', params: {} },
    { name: 'position', prepare: 'play', state: 'play', params: { teleportId: 7 } },
    { name: 'map_chunk', prepare: 'batch', state: 'play', params: { x: 0, z: 0 } },
    { name: 'chunk_batch_finished', prepare: 'batch', state: 'play', params: { batchSize: 0 } },
  ];
  for (const sample of cases) {
    const entered = deferred(); const gate = deferred(); t.after(gate.release);
    const f = fixture({ onPacket: incoming => { if (incoming.data.name === sample.name) { entered.release(); return gate.promise; } } });
    if (sample.prepare === 'login') await f.lifecycle.start();
    else if (sample.prepare === 'configuration') await configuration(f);
    else { await play(f); if (sample.prepare === 'batch') await f.lifecycle.receive(packet('play', 'chunk_batch_start')); }
    const count = f.sent.length;
    const pending = f.lifecycle.receive(packet(/** @type {IncomingPacket['state']} */ (sample.state), sample.name, sample.params));
    const outcome = rejected(pending, 'staleConnection');
    await entered.promise; const captured = f.published.at(-1)?.stamp; assert.ok(captured);
    f.setCurrent(false); assert.equal(captured.isCurrent(), false);
    gate.release(); await outcome;
    assert.equal(f.sent.length, count, sample.name); assert.equal(f.rates.length, 0);
    assert.equal(f.lifecycle.inspect().busy, false); assert.equal(f.lifecycle.inspect().batchActive, false);
  }
});

test('取消或close使待编码控制回复的最终guard失效，关闭后不提交物理写入', async t => {
  for (const reason of ['abort', 'close']) {
    const entered = deferred(); const gate = deferred(); t.after(gate.release);
    /** @type {ReturnType<typeof fixture>} */ let f;
    let blocked = 0;
    f = fixture({ sendPacket: async (outgoing, guard) => {
      if (outgoing.name === 'keep_alive') { entered.release(); await gate.promise; }
      if (guard()) f.sent.push(structuredClone(outgoing)); else blocked += 1;
    } });
    await configuration(f); const count = f.sent.length;
    const pending = f.lifecycle.receive(packet('configuration', 'keep_alive', { keepAliveId: 7n })); const outcome = rejected(pending, 'closed');
    await entered.promise;
    if (reason === 'abort') f.controller.abort(); else f.lifecycle.close('requested');
    gate.release(); await outcome;
    assert.equal(f.sent.length, count); assert.equal(blocked, 1); assert.equal(f.errors.length, 0);
  }
});

test('发送资格端口同步重入close后guard返回false，不接受关闭后的握手', async () => {
  /** @type {ReturnType<typeof fixture>} */ let f;
  let duringWrite = false; let blocked = 0;
  f = fixture({ isCurrent: () => { if (duringWrite) f.lifecycle.close('qualificationClosed'); return true; },
    sendPacket: (outgoing, guard) => {
      duringWrite = true;
      if (guard()) f.sent.push(structuredClone(outgoing)); else blocked += 1;
      duringWrite = false;
    },
  });
  await rejected(f.lifecycle.start(), 'closed');
  assert.equal(f.sent.length, 0); assert.equal(blocked, 1);
  assert.equal(f.lifecycle.inspect().terminal?.reason, 'qualificationClosed');
});

test('sender未调用最终guard时拒绝，不继续登录起始', async () => {
  const f = fixture({ sendPacket: () => {} });
  await rejected(f.lifecycle.start(), 'unguardedReply');
  assert.equal(f.attempts.length, 1); assert.equal(f.sent.length, 0); assert.equal(f.errors[0].code, 'unguardedReply');
});

test('异步配置阻断和同步配置异常均拒绝，不发送配置ACK', async () => {
  const asyncHandler = fixture({ onConfiguration: async () => { throw new Error('configuration'); } });
  await asyncHandler.lifecycle.start(); await rejected(success(asyncHandler), 'asyncConfiguration');
  assert.equal(asyncHandler.sent.length, 2); assert.equal(asyncHandler.lifecycle.inspect().incomingState, 'login');
  const throws = fixture({ onConfiguration: () => { throw new Error('configuration'); } });
  await throws.lifecycle.start(); await rejected(success(throws), 'configurationHandlerFailed'); assert.equal(throws.sent.length, 2);
  /** @type {ReturnType<typeof fixture>} */ let closes;
  closes = fixture({ onConfiguration: () => { closes.lifecycle.close('configurationClosed'); } });
  await closes.lifecycle.start(); await rejected(success(closes), 'closed');
  assert.equal(closes.sent.length, 2); assert.equal(closes.lifecycle.inspect().incomingState, 'login');
  await flush();
});

test('并发receive拒绝并使挂起归约失效，不从第二条输入生成回复', async t => {
  const entered = deferred(); const gate = deferred(); t.after(gate.release);
  const f = fixture({ onPacket: incoming => { if (incoming.data.name === 'position') { entered.release(); return gate.promise; } } });
  await play(f); const count = f.sent.length;
  const pending = f.lifecycle.receive(packet('play', 'position', { teleportId: 7 })); const outcome = rejected(pending, 'closed');
  await entered.promise;
  await rejected(f.lifecycle.receive(packet('play', 'keep_alive', { keepAliveId: 8n })), 'concurrentInput');
  gate.release(); await outcome;
  assert.equal(f.sent.length, count); assert.equal(f.errors.length, 1); assert.equal(f.errors[0].code, 'concurrentInput');
  assert.equal(f.lifecycle.inspect().busy, false);
});

test('sender、配置回调及领域回调重入receive受控失败，不接受重入后的回复', async () => {
  for (const kind of ['sender', 'configuration', 'packet']) {
    /** @type {ReturnType<typeof fixture>} */ let f;
    /** @type {Promise<void>|null} */ let nested = null;
    const reenter = () => { nested = f.lifecycle.receive(packet('login', 'cookie_request', { cookie: 'example:token' })); void nested.catch(() => {}); };
    if (kind === 'sender') {
      f = fixture({ sendPacket: (outgoing, guard) => { reenter(); if (guard()) f.sent.push(structuredClone(outgoing)); } });
      await rejected(f.lifecycle.start(), 'closed'); assert.equal(f.sent.length, 0);
    } else if (kind === 'configuration') {
      f = fixture({ onConfiguration: reenter }); await f.lifecycle.start();
      await rejected(success(f), 'closed'); assert.equal(f.sent.length, 2);
    } else {
      f = fixture({ onPacket: incoming => { if (incoming.data.name === 'position') reenter(); } });
      await play(f); const count = f.sent.length;
      await rejected(f.lifecycle.receive(packet('play', 'position', { teleportId: 7 })), 'closed'); assert.equal(f.sent.length, count);
    }
    assert.ok(nested); await rejected(nested, 'concurrentInput');
    assert.equal(f.errors.length, 1); assert.equal(f.errors[0].code, 'concurrentInput'); assert.equal(f.lifecycle.inspect().busy, false);
  }
});

test('领域和sender异常生成有限失败终态，onError自身异常不泄漏拒绝', async () => {
  const cause = new Error('domain');
  const domain = fixture({ onPacket: incoming => { if (incoming.data.name === 'position') throw cause; }, onError: async () => { throw new Error('sink'); } });
  await play(domain); const count = domain.sent.length;
  await rejected(domain.lifecycle.receive(packet('play', 'position', { teleportId: 7 })), 'packetHandlerFailed');
  assert.equal(domain.sent.length, count); assert.equal(domain.errors[0].cause, cause);
  const sender = fixture({ sendPacket: (_outgoing, guard) => { assert.equal(guard(), true); throw cause; }, onError: () => { throw new Error('sink'); } });
  await rejected(sender.lifecycle.start(), 'sendFailed'); assert.equal(sender.sent.length, 0); assert.equal(sender.errors[0].cause, cause);
  const terminal = sender.lifecycle.inspect().terminal; assert.ok(terminal);
  assert.equal(sender.lifecycle.close('later'), terminal); assert.equal(sender.errors.length, 1);
  await flush();
});

test('时钟端口同步关闭区块起始时不发布领域包，也不重建已清除批次', async () => {
  /** @type {ReturnType<typeof fixture>} */ let f;
  const clock = new FakeClock(); const readTime = clock.nowMonoMs.bind(clock); let closeOnRead = false;
  clock.nowMonoMs = () => { if (closeOnRead) f.lifecycle.close('clockClosed'); return readTime(); };
  f = fixture({ clock }); await play(f); const count = f.published.length; closeOnRead = true;
  await rejected(f.lifecycle.receive(packet('play', 'chunk_batch_start')), 'closed');
  assert.equal(f.published.length, count); assert.equal(f.lifecycle.inspect().batchActive, false);
  assert.equal(f.lifecycle.inspect().terminal?.reason, 'clockClosed'); assert.equal(f.errors.length, 0);
});

test('区块时钟拒绝非有限、负数与倒退，速率回调关闭后不发送批次确认', async () => {
  for (const time of [NaN, Infinity, -1]) {
    const f = fixture(); await play(f); f.clock.time = time;
    await rejected(f.lifecycle.receive(packet('play', 'chunk_batch_start')), 'invalidClock');
    assert.equal(f.lifecycle.inspect().batchActive, false);
  }
  const backwards = fixture(); await play(backwards); backwards.clock.advanceTo(100);
  await backwards.lifecycle.receive(packet('play', 'chunk_batch_start')); backwards.clock.time = 99;
  await rejected(backwards.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })), 'invalidClock');
  /** @type {ReturnType<typeof fixture>} */ let closes;
  closes = fixture({ getChunkRate: () => { closes.lifecycle.close('rateClosed'); return 8; } });
  await play(closes); await closes.lifecycle.receive(packet('play', 'chunk_batch_start'));
  await rejected(closes.lifecycle.receive(packet('play', 'chunk_batch_finished', { batchSize: 0 })), 'closed');
  assert.equal(closes.sent.some(item => item.name === 'chunk_batch_received'), false);
});

test('取消或close先使待归约位置失效，迟到领域完成不再确认传送', async t => {
  for (const reason of ['abort', 'close']) {
    const entered = deferred(); const gate = deferred(); t.after(gate.release);
    const f = fixture({ onPacket: incoming => { if (incoming.data.name === 'position') { entered.release(); return gate.promise; } } });
    await play(f); const count = f.sent.length;
    const pending = f.lifecycle.receive(packet('play', 'position', { teleportId: 7 })); const outcome = rejected(pending, 'closed');
    await entered.promise; const captured = f.published.at(-1)?.stamp; assert.ok(captured);
    if (reason === 'abort') f.controller.abort(); else f.lifecycle.close('requested');
    assert.equal(captured.isCurrent(), false); gate.release(); await outcome;
    assert.equal(f.sent.length, count); assert.equal(f.errors.length, 0);
  }
});

test('服务端断开先关闭回复资格，再向领域传递理由且保留终态', async () => {
  for (const state of /** @type {const} */ (['login', 'configuration', 'play'])) {
    /** @type {ReturnType<typeof fixture>} */ let f;
    f = fixture({ onPacket: (incoming, stamp) => {
      if (['disconnect', 'kick_disconnect'].includes(incoming.data.name)) {
        assert.equal(f.lifecycle.inspect().terminal?.reason, 'serverDisconnected');
        assert.equal(stamp.isCurrent(), false);
      }
    } });
    if (state === 'login') await f.lifecycle.start(); else if (state === 'configuration') await configuration(f); else await play(f);
    const count = f.sent.length; const name = state === 'play' ? 'kick_disconnect' : 'disconnect';
    await f.lifecycle.receive(packet(state, name, { reason: { type: 'string', value: '连接结束' } }));
    assert.equal(f.sent.length, count); assert.equal(f.published.at(-1)?.packet.data.name, name);
    await rejected(f.lifecycle.receive(packet(state, 'cookie_request', { cookie: 'example:token' })), 'closed');
    const terminal = f.lifecycle.inspect().terminal; assert.equal(f.lifecycle.close('later'), terminal);
    assert.equal(f.errors.length, 0);
  }
  const broken = fixture({ onPacket: incoming => { if (incoming.data.name === 'disconnect') throw new Error('reason'); } });
  await broken.lifecycle.start();
  await rejected(broken.lifecycle.receive(packet('login', 'disconnect', { reason: { type: 'string', value: '连接结束' } })), 'disconnectHandlerFailed');
  assert.equal(broken.lifecycle.inspect().terminal?.reason, 'serverDisconnected'); assert.equal(broken.errors.length, 0);
});

test('预先取消与重复close保持首个终态，后续start和输入不产生控制包', async () => {
  const controller = new AbortController(); controller.abort();
  const aborted = fixture({ signal: controller.signal }); await rejected(aborted.lifecycle.start(), 'closed');
  assert.equal(aborted.attempts.length, 0); assert.equal(aborted.lifecycle.inspect().terminal?.reason, 'cancelled');
  const f = fixture(); const initial = f.lifecycle.inspect().revision;
  const first = f.lifecycle.close('requested'); assert.equal(f.lifecycle.close('again'), first);
  assert.equal(f.lifecycle.inspect().revision, initial + 1);
  await rejected(f.lifecycle.start(), 'closed'); await rejected(f.lifecycle.receive(packet('login', 'success', { username: 'Steve', uuid: steveUuid })), 'closed');
  assert.equal(f.attempts.length, 0); assert.equal(f.errors.length, 0); assert.equal(f.clock.pendingCount, 0);
});

test('入站状态、方向、参数形状与启动资格明确核验', async () => {
  const unstarted = fixture(); await rejected(unstarted.lifecycle.receive(packet('login', 'success', { username: 'Steve', uuid: steveUuid })), 'notStarted');
  const bad = [
    { ...packet('configuration', 'ping', { id: 1 }) },
    { ...packet('login', 'cookie_request', { cookie: 'example:token' }), direction: 'toServer' },
    { ...packet('login', 'success'), data: { name: 'success', params: [] } },
    { ...packet('login', 'success'), data: { name: 'success', params: null } },
    { ...packet('login', 'success'), data: { name: 1, params: {} } },
    null,
  ];
  for (const incoming of bad) {
    const f = fixture(); await f.lifecycle.start();
    await rejected(f.lifecycle.receive(/** @type {any} */ (incoming)), 'wrongReceiveState');
    assert.equal(f.sent.length, 2); assert.equal(f.published.length, 0);
  }
  const throws = fixture({ isCurrent: () => { throw new Error('qualification'); } });
  await rejected(throws.lifecycle.start(), 'staleConnection'); assert.equal(throws.sent.length, 0);
});

test('两个实例的异步归约、取消、回复与配置代次保持隔离', async t => {
  const entered = deferred(); const gate = deferred(); t.after(gate.release);
  const a = fixture({ onPacket: incoming => { if (incoming.data.name === 'position') { entered.release(); return gate.promise; } } });
  const b = fixture(); await Promise.all([play(a), play(b)]);
  const count = a.sent.length;
  const pending = a.lifecycle.receive(packet('play', 'position', { teleportId: 7 })); const outcome = rejected(pending, 'closed');
  await entered.promise;
  await b.lifecycle.receive(packet('play', 'keep_alive', { keepAliveId: 9007199254740993n }));
  await b.lifecycle.receive(packet('play', 'block_change', { location: { x: 0, y: 64, z: 0 }, type: 1 }));
  const bStamp = b.published.at(-1)?.stamp; assert.ok(bStamp); assert.equal(bStamp.isCurrent(), true);
  a.controller.abort(); gate.release(); await outcome;
  assert.equal(a.sent.length, count); assert.equal(bStamp.isCurrent(), true); assert.equal(b.lifecycle.inspect().terminal, null);
  assert.deepEqual(b.sent.at(-1), { state: 'play', name: 'keep_alive', params: { keepAliveId: 9007199254740993n } });
  await b.lifecycle.receive(packet('play', 'start_configuration'));
  assert.equal(b.lifecycle.inspect().configurationEpoch, 2); assert.equal(a.lifecycle.inspect().configurationEpoch, 1);
  await b.lifecycle.receive(packet('configuration', 'select_known_packs', { packs: [] }));
  assert.deepEqual(b.sent.at(-1), { state: 'configuration', name: 'select_known_packs', params: { packs: [] } });
  assert.equal(a.errors.length, 0); assert.equal(b.errors.length, 0);
});

test('已接受的完整客户端设置包含不可枚举数据字段时，快照仍保留全部固定字段', async () => {
  const settings = { ...clientSettings };
  for (const key of Object.keys(settings)) Object.defineProperty(settings, key, { enumerable: false });
  const f = fixture({ clientSettings: settings });
  await f.lifecycle.start(); await success(f);
  assert.deepEqual(f.sent.at(-1), { state: 'configuration', name: 'settings', params: clientSettings });
});

test('外部配置、压缩和时钟端口抛ProtocolLifecycleError仍进入失败终态并阻断后续Cookie', async () => {
  for (const port of ['configuration', 'compression', 'clock']) {
    const cause = new ProtocolLifecycleError('externalPortFailure', '外部端口异常。');
    /** @type {ReturnType<typeof fixture>} */ let f;
    /** @type {Promise<void>} */ let pending;
    if (port === 'configuration') {
      f = fixture({ onConfiguration: () => { throw cause; } });
      await f.lifecycle.start(); pending = success(f);
    } else if (port === 'compression') {
      f = fixture({ setCompressionThreshold: () => { throw cause; } });
      await f.lifecycle.start(); pending = f.lifecycle.receive(packet('login', 'compress', { threshold: 0 }));
    } else {
      const clock = new FakeClock(); let throwOnRead = false;
      clock.nowMonoMs = () => { if (throwOnRead) throw cause; return 0; };
      f = fixture({ clock }); await play(f); throwOnRead = true;
      pending = f.lifecycle.receive(packet('play', 'chunk_batch_start'));
    }
    await rejected(pending, port === 'configuration' ? 'configurationHandlerFailed' : 'lifecycleFailed');
    const snapshot = f.lifecycle.inspect(); const count = f.sent.length;
    assert.equal(snapshot.terminal?.status, 'failed', port);
    assert.equal(f.errors.length, 1, port); assert.equal(snapshot.terminal?.error, f.errors[0]);
    assert.equal(f.errors[0].cause, cause); assert.equal(snapshot.busy, false);
    await rejected(f.lifecycle.receive(packet(snapshot.incomingState, 'cookie_request', { cookie: 'example:token' })), 'closed');
    assert.equal(f.sent.length, count, port); assert.equal(f.errors.length, 1);
    assert.equal(f.lifecycle.close('later'), snapshot.terminal);
  }
});

test('已接受回复后的微任务close阻断握手、登录ACK和配置完成ACK的后续状态推进', async () => {
  const cases = [
    { name: 'set_protocol', prepare: 'none', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.start() },
    { name: 'login_acknowledged', prepare: 'login', trigger: /** @param {ReturnType<typeof fixture>} f */ f => success(f) },
    { name: 'finish_configuration', prepare: 'configuration', trigger: /** @param {ReturnType<typeof fixture>} f */ f => f.lifecycle.receive(packet('configuration', 'finish_configuration')) },
  ];
  for (const sample of cases) {
    /** @type {ReturnType<typeof fixture>} */ let f;
    /** @type {ReturnType<Lifecycle['inspect']>[]} */ const closeSnapshots = [];
    f = fixture({ sendPacket: (outgoing, guard) => {
      f.commit(outgoing, guard);
      if (outgoing.name === sample.name) queueMicrotask(() => queueMicrotask(() => {
        f.lifecycle.close('afterAcceptedReply'); closeSnapshots.push(f.lifecycle.inspect());
      }));
    } });
    if (sample.prepare === 'login') await f.lifecycle.start();
    else if (sample.prepare === 'configuration') await configuration(f);
    let failure = /** @type {unknown} */ (null);
    try { await sample.trigger(f); } catch (error) { failure = error; }
    assert.equal(closeSnapshots.length, 1, sample.name);
    const closed = closeSnapshots[0]; const completed = f.lifecycle.inspect();
    assert.equal(completed.incomingState, closed.incomingState, sample.name);
    assert.equal(completed.outgoingState, closed.outgoingState, sample.name);
    assert.equal(completed.revision, closed.revision, sample.name);
    assert.equal(completed.configurationEpoch, closed.configurationEpoch, sample.name);
    assert.equal(completed.terminal, closed.terminal);
    assert.equal(completed.terminal?.reason, 'afterAcceptedReply'); assert.equal(completed.busy, false);
    assert.ok(failure instanceof ProtocolLifecycleError && failure.code === 'closed', sample.name);
    const count = f.sent.length;
    await rejected(f.lifecycle.receive(packet(closed.incomingState, 'cookie_request', { cookie: 'example:token' })), 'closed');
    assert.equal(f.sent.length, count); assert.equal(f.errors.length, 0);
  }
});

test('登录成功领域publish返回后的微任务close不递增配置代次或重新配置', async () => {
  /** @type {ReturnType<typeof fixture>} */ let f;
  /** @type {ReturnType<Lifecycle['inspect']>[]} */ const closeSnapshots = [];
  f = fixture({ onPacket: incoming => {
    if (incoming.data.name === 'success') queueMicrotask(() => queueMicrotask(() => {
      f.lifecycle.close('afterLoginPublication'); closeSnapshots.push(f.lifecycle.inspect());
    }));
  } });
  await f.lifecycle.start();
  await rejected(success(f), 'closed');
  assert.equal(closeSnapshots.length, 1);
  const closed = closeSnapshots[0]; const completed = f.lifecycle.inspect();
  assert.equal(completed.configurationEpoch, closed.configurationEpoch);
  assert.equal(completed.revision, closed.revision);
  assert.equal(completed.incomingState, closed.incomingState);
  assert.equal(completed.outgoingState, closed.outgoingState);
  assert.equal(completed.terminal, closed.terminal);
  assert.equal(completed.terminal?.reason, 'afterLoginPublication');
  assert.equal(f.configurations.length, 0); assert.equal(f.sent.length, 2); assert.equal(f.errors.length, 0);
  await rejected(f.lifecycle.receive(packet(closed.incomingState, 'cookie_request', { cookie: 'example:token' })), 'closed');
  assert.equal(f.sent.length, 2);
});

test('校正回复的缺失、编号、PosRot、访问器与异步资格不能产生确认',async()=>{
  const base=positionReplyFixture({teleportId:7});
  let reads=0;const accessor={...base};Object.defineProperty(accessor,'position',{get:()=>{reads++;return base.position;}});
  const invalid=[null,{...base,teleportId:8},{...base,position:{...base.position,onGround:true}},
    {...base,position:{...base.position,x:NaN}},{...base,position:{...base.position,yaw:0.1}},accessor];
  for(const reply of invalid) {
    const f=fixture({onPacket:incoming=>incoming.data.name==='position'?/** @type {any} */(reply):undefined});await play(f);const count=f.sent.length;
    await rejected(f.lifecycle.receive(packet('play','position',{teleportId:7})),'invalidPositionReply');assert.equal(f.sent.length,count);
  }
  assert.equal(reads,0);
  const asyncGuard=fixture({onPacket:incoming=>incoming.data.name==='position'?/** @type {any} */({...base,isCurrent:()=>Promise.reject(new Error('async guard'))}):undefined});
  await play(asyncGuard);const count=asyncGuard.sent.length;await rejected(asyncGuard.lifecycle.receive(packet('play','position',{teleportId:7})),'sendFailed');assert.equal(asyncGuard.sent.length,count);await flush();
});
test('两次校正回复实际发送后才调用同步complete，异步完成不能报告收敛',async()=>{
  let completed=0;
  const f=fixture({onPacket:incoming=>incoming.data.name==='position'?{...positionReplyFixture({teleportId:7,x:101,y:65,z:2,yaw:450,pitch:120}),complete:()=>{completed++;assert.deepEqual(f.sent.slice(-2).map(packet=>packet.name),['teleport_confirm','position_look']);return true;}}:undefined});
  await play(f);await f.lifecycle.receive(packet('play','position',{teleportId:7,x:1,y:64,z:0}));assert.equal(completed,1);assert.equal(f.sent.at(-1)?.params.x,101);
  const invalid=fixture({onPacket:incoming=>incoming.data.name==='position'?/** @type {any} */({...positionReplyFixture({teleportId:7}),complete:()=>Promise.resolve(true)}):undefined});
  await play(invalid);await rejected(invalid.lifecycle.receive(packet('play','position',{teleportId:7})),'positionReplyCompletionFailed');
  assert.deepEqual(invalid.sent.slice(-2).map(packet=>packet.name),['teleport_confirm','position_look']);assert.equal(invalid.lifecycle.inspect().terminal?.status,'failed');
});
