import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { createWireEncoder } from '../../../src/adapters/minecraft/wireEncoder.js';
import { createFrameTransport } from '../../../src/adapters/minecraft/frameTransport.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../../../src/adapters/minecraft/protocolLifecycle.js';
import { createMonotonicClock } from '../../../src/sessions/clock.js';
import { createPlayerPosition } from '../../../src/world/playerPosition.js';
import { playerPositionInput } from '../../../src/adapters/minecraft/playerPositionInput.js';

const version = '1.21.1';
const data = minecraftData(version);
const schemaBefore = JSON.stringify(data.protocol);
const authoritativeUuid = '01234567-89ab-4cde-8123-456789abcdef';
const clientSettings = Object.freeze({ locale: 'zh_cn', viewDistance: 8, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true });
const settingsHex = '00057a685f636e0800017f010001';
const tag = value => ({ type: 'string', value });

function hex(value) { return Buffer.from(value.replaceAll(' ', ''), 'hex'); }
function varint(value) {
  value >>>= 0;
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(value ? byte | 128 : byte); } while (value);
  return Buffer.from(bytes);
}
function framed(body, threshold = null) {
  const payload = threshold === null ? body : body.length < threshold ? Buffer.concat([Buffer.from([0]), body]) : Buffer.concat([varint(body.length), deflateSync(body)]);
  return Buffer.concat([varint(payload.length), payload]);
}
function readVarint(bytes, offset = 0) {
  let value = 0;
  for (let index = 0; index < 5; index += 1) {
    assert.ok(offset + index < bytes.length);
    const byte = bytes[offset + index];
    value += (byte & 127) * 2 ** (index * 7);
    if (!(byte & 128)) return { value, size: index + 1 };
  }
  throw new Error('夹具VarInt超过五字节。');
}
function wireBody(wire, threshold) {
  const length = readVarint(wire);
  assert.equal(length.value, wire.length - length.size);
  const payload = wire.subarray(length.size);
  if (threshold === null) return Buffer.from(payload);
  const declaration = readVarint(payload);
  if (declaration.value === 0) {
    const body = payload.subarray(declaration.size);
    assert.ok(body.length < threshold);
    return Buffer.from(body);
  }
  assert.ok(declaration.value >= threshold);
  const decoded = inflateSync(payload.subarray(declaration.size), { maxOutputLength: declaration.value, info: true });
  assert.equal(decoded.engine.bytesWritten, payload.length - declaration.size);
  assert.equal(decoded.buffer.length, declaration.value);
  return decoded.buffer;
}
function success(username = 'Notch', uuid = authoritativeUuid) {
  return { uuid, username, properties: [{ name: 'test', value: 'value', signature: undefined }], strictErrorHandling: true };
}
function registry() {
  return { id: 'minecraft:test', entries: [{ key: 'minecraft:entry', value: { type: 'compound', value: { text: tag('\0😀') } } }] };
}
function login() {
  return { entityId: 7, isHardcore: false, worldNames: ['minecraft:overworld'], maxPlayers: 20, viewDistance: 8, simulationDistance: 8, reducedDebugInfo: false, enableRespawnScreen: true, doLimitedCrafting: false,
    worldState: { dimension: 0, name: 'minecraft:overworld', hashedSeed: 0n, gamemode: 'survival', previousGamemode: 255, isDebug: false, isFlat: false, death: undefined, portalCooldown: 0 }, enforcesSecureChat: false };
}
function position(teleportId = 300) { return { x: 1, y: 64, z: -2, yaw: 90, pitch: 0, flags: { _value: 0 }, teleportId }; }
function chunk(x = 0) {
  return { x, z: 0, heightmaps: { type: 'compound', value: {} }, chunkData: Buffer.alloc(0), blockEntities: [], skyLightMask: [], blockLightMask: [], emptySkyLightMask: [], emptyBlockLightMask: [], skyLight: [], blockLight: [] };
}

function fixture(options = {}) {
  const username = options.username ?? 'Notch';
  const controller = new AbortController();
  const clock = createMonotonicClock();
  const boundaries = new Map();
  const encoders = new Map();
  const parsers = [];
  const sent = [];
  const received = [];
  const observed = [];
  const pendingObservations = [];
  const configurations = [];
  const stamps = [];
  const visits = [];
  const events = [];
  const thresholds = [];
  const rateDetails = [];
  const errors = [];
  const frameErrors = [];
  let current = true;
  let positions=null,sequence=0,entityRevision=0;
  let lifecycle;
  let harness;
  function boundary(state, direction) {
    const key = state + '/' + direction;
    if (!boundaries.has(key)) boundaries.set(key, createPacketBoundary({ state, direction, data, createDeserializer: settings => {
      const metrics = { ...settings, parses: 0 };
      parsers.push(metrics);
      const parser = protocol.createDeserializer(settings);
      return { parsePacketBuffer(bytes) { metrics.parses += 1; return parser.parsePacketBuffer(bytes); }, destroy: () => parser.destroy() };
    } }));
    return boundaries.get(key);
  }
  function body(state, name, params = {}) {
    if (!encoders.has(state)) encoders.set(state, createWireEncoder({ types: { ...data.protocol.types, ...data.protocol[state].toClient.types }, root: 'packet' }));
    const input = { name, params };
    const before = structuredClone(input);
    const bytes = encoders.get(state).encode(input);
    assert.deepEqual(structuredClone(input), before);
    assert.ok(bytes.length > 0 && bytes.length < 65536, '研究包体保持有界。');
    return bytes;
  }
  const observer = createFrameTransport({ clock, onError: error => frameErrors.push(error), onPacket: bytes => {
    const expected = pendingObservations.shift();
    assert.ok(expected, '每个出站帧须有唯一已登记所有者。');
    const packet = boundary(expected.state, 'toServer').decode(bytes);
    assert.equal(packet.metadata.size, bytes.length);
    assert.deepEqual(packet.data, { name: expected.name, params: expected.params });
    observed.push({ state: packet.state, name: packet.data.name, params: structuredClone(packet.data.params), body: Buffer.from(bytes) });
  } });
  const ingress = createFrameTransport({ clock, onError: error => frameErrors.push(error), onPacket: async bytes => {
    const state = lifecycle.inspect().incomingState;
    const packet = boundary(state, 'toClient').decode(bytes);
    assert.equal(packet.metadata.size, bytes.length);
    received.push({ state, name: packet.data.name, params: structuredClone(packet.data.params), body: Buffer.from(bytes) });
    await lifecycle.receive(packet);
  } });
  lifecycle = createProtocolLifecycle({
    signal: controller.signal, clock, isCurrent: () => current,
    endpoint: { host: 'localhost', port: 25565 }, username, clientSettings: { ...clientSettings },
    async sendPacket(packet, guard) {
      assert.equal(packet.state, lifecycle.inspect().outgoingState);
      const copied = { state: packet.state, name: packet.name, params: structuredClone(packet.params) };
      const bytes = boundary(packet.state, 'toServer').encode({ name: packet.name, params: packet.params });
      const threshold = ingress.inspect().compressionThreshold;
      const wire = await ingress.encode(bytes);
      await options.beforeWrite?.(packet, harness);
      if (!guard()) throw new Error('实际写入资格已经失效。');
      assert.deepEqual(wireBody(wire, threshold), bytes);
      const record = { ...copied, body: Buffer.from(bytes), wire: Buffer.from(wire), threshold };
      sent.push(record);
      events.push('send:' + packet.state + '/' + packet.name);
      pendingObservations.push(copied);
      assert.equal(observer.decode(wire), true);
      await observer.idle();
      assert.equal(pendingObservations.length, 0);
      assert.deepEqual(observed.at(-1).body, bytes);
    },
    setCompressionThreshold(threshold) {
      thresholds.push(threshold);
      assert.equal(observer.setCompressionThreshold(threshold), true);
      return ingress.setCompressionThreshold(threshold);
    },
    onConfiguration(event) {
      for (const stamp of stamps) assert.equal(stamp.isCurrent(), false, '配置重入回调前旧资格已失效。');
      positions?.dispose();positions=null;
      configurations.push({ ...event });
      events.push('configuration:' + event.configurationEpoch);
      options.onConfiguration?.(event, harness);
    },
    async onPacket(packet, stamp) {
      if (packet.data.name !== 'disconnect' && packet.data.name !== 'kick_disconnect') assert.equal(stamp.isCurrent(), true);
      stamps.push(stamp);
      visits.push({ state: packet.state, name: packet.data.name, params: structuredClone(packet.data.params), configurationEpoch: stamp.configurationEpoch });
      events.push('publish:' + packet.state + '/' + packet.data.name);
      sequence++;
      if(packet.data.name==='login') {
        positions?.dispose();const scope={sessionRef:username,epoch:1,configurationEpoch:stamp.configurationEpoch,dimensionEpoch:stamp.configurationEpoch,entityRevision:++entityRevision};
        positions=createPlayerPosition({scope,clock,isCurrent:scope=>current&&!controller.signal.aborted&&!lifecycle.inspect().terminal&&scope.configurationEpoch===lifecycle.inspect().configurationEpoch,onInvalidate:()=>true});
      }
      const reply=packet.data.name==='position'?positions.applyCorrection(playerPositionInput(packet.data.params,sequence)):undefined;
      await options.onPacket?.(packet, stamp, harness);return reply;
    },
    getChunkRate(details) {
      rateDetails.push({ ...details });
      return options.chunkRate ?? 1.25;
    },
    onError: error => errors.push(error),
  });
  async function feed(wire) {
    const before = Buffer.from(wire);
    assert.equal(ingress.decode(wire), true);
    await ingress.idle();
    assert.deepEqual(wire, before);
    return ingress.inspect();
  }
  function packet(state, name, params = {}, threshold = null) { return framed(body(state, name, params), threshold); }
  async function enterPlay(threshold = null) {
    await lifecycle.start();
    const prefix = threshold === null ? [] : [packet('login', 'compress', { threshold })];
    await feed(Buffer.concat([...prefix, packet('login', 'success', success(username), threshold), packet('configuration', 'select_known_packs', { packs: [{ namespace: 'minecraft', id: 'core', version }] }, threshold),
      packet('configuration', 'registry_data', registry(), threshold), packet('configuration', 'finish_configuration', {}, threshold), packet('play', 'login', login(), threshold)]));
    assert.equal(lifecycle.inspect().incomingState, 'play');
    assert.equal(lifecycle.inspect().outgoingState, 'play');
    assert.equal(lifecycle.inspect().terminal, null);
    assert.deepEqual(frameErrors, []);
    assert.deepEqual(errors, []);
  }
  async function cleanup() {
    lifecycle.close('fixtureComplete');positions?.dispose();
    ingress.cancel(); observer.cancel();
    await ingress.idle(); await observer.idle();
    for (const value of boundaries.values()) value.dispose();
    for (const value of encoders.values()) value.dispose();
    clock.dispose();
    assert.equal(pendingObservations.length, 0);
    assert.equal(ingress.inspect().nativeJobs, 0);
    assert.equal(observer.inspect().nativeJobs, 0);
  }
  harness = { username, controller, lifecycle, ingress, observer, body, packet, feed, enterPlay, cleanup, sent, observed, received, configurations, visits, stamps, events, thresholds, rateDetails, errors, frameErrors, parsers, setCurrent: value => { current = value; } };
  return harness;
}
function sentBodies(value, state, name) { return value.sent.filter(packet => packet.state === state && packet.name === name).map(packet => packet.body); }
function healthy(value) {
  assert.deepEqual(value.errors, []);
  assert.deepEqual(value.frameErrors, []);
  assert.equal(value.lifecycle.inspect().busy, false);
  assert.equal(value.lifecycle.inspect().terminal, null);
  assert.equal(value.ingress.inspect().queuedInputBytes, 0);
  assert.equal(value.ingress.inspect().activeFrameBytes, 0);
  assert.equal(value.observed.length, value.sent.length);
}

test('公开版本与offline身份固定，握手和login_start有独立精确字节', { timeout: 10000 }, async t => {
  assert.equal(data.version.minecraftVersion, version); assert.equal(data.version.version, 767); assert.equal(data.version.dataVersion, 3955);
  assert.equal(offlinePlayerUuid('Notch'), 'b50ad385-829d-3141-a216-7e7d7539ba7f');
  const value = fixture(); t.after(value.cleanup);
  await value.lifecycle.start();
  assert.deepEqual(value.sent.map(packet => [packet.state, packet.name]), [['handshaking', 'set_protocol'], ['login', 'login_start']]);
  assert.deepEqual(value.sent[0].body, hex('00ff05096c6f63616c686f737463dd02'));
  assert.deepEqual(value.sent[1].body, hex('00054e6f746368b50ad385829d3141a2167e7d7539ba7f'));
  assert.deepEqual(value.sent[0].wire, framed(value.sent[0].body));
  assert.equal(value.lifecycle.inspect().incomingState, 'login');
  healthy(value);
});

test('连续真实帧按login→configuration→play切换，ACK保留旧状态且known packs为空', { timeout: 10000 }, async t => {
  const value = fixture({ onPacket: async () => { await Promise.resolve(); } }); t.after(value.cleanup);
  await value.enterPlay(0);
  assert.deepEqual(value.sent.map(packet => packet.state + '/' + packet.name), ['handshaking/set_protocol', 'login/login_start', 'login/login_acknowledged', 'configuration/settings', 'configuration/select_known_packs', 'configuration/finish_configuration']);
  assert.deepEqual(sentBodies(value, 'login', 'login_acknowledged'), [hex('03')]);
  assert.deepEqual(sentBodies(value, 'configuration', 'settings'), [hex(settingsHex)]);
  assert.deepEqual(sentBodies(value, 'configuration', 'select_known_packs'), [hex('0700')]);
  assert.deepEqual(sentBodies(value, 'configuration', 'finish_configuration'), [hex('03')]);
  assert.equal(value.visits.find(packet => packet.name === 'success').params.uuid, authoritativeUuid);
  assert.notEqual(authoritativeUuid, offlinePlayerUuid(value.username));
  assert.deepEqual(value.visits.map(packet => packet.state + '/' + packet.name), ['login/success', 'configuration/registry_data', 'configuration/finish_configuration', 'play/login']);
  assert.equal(value.visits[1].params.entries[0].value.value.text.value, '\0😀');
  assert.deepEqual(value.configurations, [{ configurationEpoch: 1, initial: true }]);
  assert.ok(value.events.indexOf('configuration:1') < value.events.indexOf('send:login/login_acknowledged'));
  assert.equal(value.sent.slice(2).every(packet => packet.threshold === 0), true);
  healthy(value);
});

test('粘包中signed32最大压缩阈值、零压缩与负关闭即时生效，回复封套对应实际模式', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.lifecycle.start();
  const wire = Buffer.concat([
    framed(hex('03ffffffff07')),
    value.packet('login', 'cookie_request', { cookie: 'nonce' }, 2147483647),
    framed(hex('0300'), 2147483647),
    value.packet('login', 'login_plugin_request', { messageId: 7, channel: 'minecraft:test', data: Buffer.from([1, 2]) }, 0),
    framed(hex('038080808008'), 0),
    value.packet('login', 'success', success()),
    value.packet('configuration', 'finish_configuration'),
  ]);
  await value.feed(wire);
  assert.deepEqual(value.thresholds, [2147483647, 0, null]);
  const cookie = value.sent.find(packet => packet.name === 'cookie_response');
  const plugin = value.sent.find(packet => packet.name === 'login_plugin_response');
  const acknowledgement = value.sent.find(packet => packet.name === 'login_acknowledged');
  assert.ok(cookie && plugin && acknowledgement);
  assert.deepEqual(cookie.body, hex('04056e6f6e636500'));
  assert.equal(cookie.threshold, 2147483647); assert.deepEqual(cookie.wire, framed(cookie.body, 2147483647));
  assert.deepEqual(plugin.body, hex('020700'));
  assert.equal(plugin.threshold, 0); assert.deepEqual(plugin.wire, framed(plugin.body, 0));
  assert.deepEqual(acknowledgement.body, hex('03'));
  assert.equal(acknowledgement.threshold, null); assert.deepEqual(acknowledgement.wire, hex('0103'));
  assert.equal(value.lifecycle.inspect().incomingState, 'play'); healthy(value);
});

for (const threshold of [-1, -2147483648]) test('合法负压缩阈值' + threshold + '关闭封套并保持login状态', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.lifecycle.start();
  await value.feed(value.packet('login', 'compress', { threshold }));
  assert.deepEqual(value.thresholds, [null]);
  assert.equal(value.lifecycle.inspect().incomingState, 'login');
  assert.equal(value.sent.length, 2);
  healthy(value);
});

test('configuration和play的keepalive/pong独立回送完整signed64/signed32且每包只回一次', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.lifecycle.start();
  await value.feed(Buffer.concat([
    value.packet('login', 'success', success()),
    value.packet('configuration', 'keep_alive', { keepAliveId: -(1n << 63n) }),
    value.packet('configuration', 'ping', { id: -123 }),
    value.packet('configuration', 'finish_configuration'),
    value.packet('play', 'keep_alive', { keepAliveId: (1n << 63n) - 1n }),
    value.packet('play', 'ping', { id: -2147483648 }),
  ]));
  assert.deepEqual(sentBodies(value, 'configuration', 'keep_alive'), [hex('048000000000000000')]);
  assert.deepEqual(sentBodies(value, 'configuration', 'pong'), [hex('05ffffff85')]);
  assert.deepEqual(sentBodies(value, 'play', 'keep_alive'), [hex('187fffffffffffffff')]);
  assert.deepEqual(sentBodies(value, 'play', 'pong'), [hex('2780000000')]);
  assert.equal(value.sent.filter(packet => packet.name === 'keep_alive').length, 2);
  assert.equal(value.sent.filter(packet => packet.name === 'pong').length, 2);
  healthy(value);
});

test('位置先局部归约再确认原teleportId，领域回调改写不能改变控制回复', { timeout: 10000 }, async t => {
  const value = fixture({ onPacket(packet, _stamp, owned) {
    if (packet.data.name === 'position') { owned.events.push('positionApplied'); packet.data.params.teleportId = 999; }
  } }); t.after(value.cleanup); await value.enterPlay();
  const body = value.body('play', 'position', position());
  assert.deepEqual(body, hex('403ff00000000000004050000000000000c00000000000000042b400000000000000ac02'));
  await value.feed(framed(body));
  assert.deepEqual(sentBodies(value, 'play', 'teleport_confirm'), [hex('00ac02')]);
  assert.deepEqual(sentBodies(value,'play','position_look'),[hex('1b3ff00000000000004050000000000000c00000000000000042b400000000000000')]);
  assert.deepEqual(value.sent.slice(-2).map(packet=>packet.name),['teleport_confirm','position_look']);
  assert.ok(value.events.indexOf('positionApplied') < value.events.indexOf('send:play/teleport_confirm'));
  healthy(value);
});

test('chunk batch仅在当前区块归约结束后回复一次，原batchSize和速率具有精确字节', { timeout: 10000 }, async t => {
  const value = fixture({ onPacket: async (packet, _stamp, owned) => {
    if (packet.data.name === 'map_chunk') { await Promise.resolve(); owned.events.push('chunkApplied'); }
    if (packet.data.name === 'chunk_batch_finished') packet.data.params.batchSize = 99;
  } }); t.after(value.cleanup); await value.enterPlay(0);
  await value.feed(Buffer.concat([value.packet('play', 'chunk_batch_start', {}, 0), value.packet('play', 'map_chunk', chunk(), 0), value.packet('play', 'chunk_batch_finished', { batchSize: 1 }, 0)]));
  assert.deepEqual(sentBodies(value, 'play', 'chunk_batch_received'), [hex('083fa00000')]);
  assert.equal(value.rateDetails.length, 1);
  assert.equal(value.rateDetails[0].batchSize, 1); assert.ok(value.rateDetails[0].elapsedMs >= 0);
  assert.ok(value.events.indexOf('chunkApplied') < value.events.indexOf('send:play/chunk_batch_received'));
  assert.equal(value.lifecycle.inspect().batchActive, false);
  healthy(value);
});

test('连续两个chunk批区间各有一个归属回复，不等待下一批或其他未来入站', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.enterPlay();
  await value.feed(Buffer.concat([
    value.packet('play', 'chunk_batch_start'), value.packet('play', 'map_chunk', chunk(0)), value.packet('play', 'chunk_batch_finished', { batchSize: 1 }),
    value.packet('play', 'chunk_batch_start'), value.packet('play', 'map_chunk', chunk(1)), value.packet('play', 'map_chunk', chunk(2)), value.packet('play', 'chunk_batch_finished', { batchSize: 2 }),
  ]));
  assert.deepEqual(sentBodies(value, 'play', 'chunk_batch_received'), [hex('083fa00000'), hex('083fa00000')]);
  assert.deepEqual(value.rateDetails.map(details => details.batchSize), [1, 2]);
  healthy(value);
});

test('play→configuration重入先失效旧stamp，ACK仍为play且配置完成无需重新登录', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.enterPlay(0);
  await value.feed(value.packet('play', 'position', position(), 0));
  const oldStamp = value.stamps.at(-1); assert.equal(oldStamp.isCurrent(), true);
  const before = value.sent.length;
  await value.feed(Buffer.concat([value.packet('play', 'start_configuration', {}, 0), value.packet('configuration', 'select_known_packs', { packs: [] }, 0), value.packet('configuration', 'registry_data', registry(), 0), value.packet('configuration', 'finish_configuration', {}, 0), value.packet('play', 'ping', { id: 1 }, 0)]));
  assert.equal(oldStamp.isCurrent(), false);
  assert.deepEqual(value.configurations, [{ configurationEpoch: 1, initial: true }, { configurationEpoch: 2, initial: false }]);
  assert.deepEqual(value.sent.slice(before).map(packet => packet.state + '/' + packet.name), ['play/configuration_acknowledged', 'configuration/settings', 'configuration/select_known_packs', 'configuration/finish_configuration', 'play/pong']);
  assert.deepEqual(sentBodies(value, 'play', 'configuration_acknowledged'), [hex('0c')]);
  assert.deepEqual(sentBodies(value, 'configuration', 'settings'), [hex(settingsHex), hex(settingsHex)]);
  assert.equal(value.sent.filter(packet => packet.name === 'login_start').length, 1);
  assert.ok(value.events.indexOf('configuration:2') < value.events.indexOf('send:play/configuration_acknowledged'));
  assert.equal(value.ingress.inspect().compressionThreshold, 0);
  healthy(value);
});

test('配置重入的仅JoinWorld路径可直接finish，不要求下一条known packs或注册包', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.enterPlay();
  await value.feed(Buffer.concat([value.packet('play', 'start_configuration'), value.packet('configuration', 'finish_configuration'), value.packet('play', 'keep_alive', { keepAliveId: 1n })]));
  assert.deepEqual(sentBodies(value, 'configuration', 'select_known_packs'), [hex('0700')]);
  assert.deepEqual(sentBodies(value, 'play', 'configuration_acknowledged'), [hex('0c')]);
  assert.deepEqual(sentBodies(value, 'configuration', 'finish_configuration'), [hex('03'), hex('03')]);
  assert.deepEqual(sentBodies(value, 'play', 'keep_alive'), [hex('180000000000000001')]);
  healthy(value);
});

test('两个会话的身份、压缩、配置代次与回复隔离，关闭其一不影响另一会话', { timeout: 10000 }, async t => {
  const first = fixture({ username: 'Alice' }); const second = fixture({ username: 'Bob' });
  t.after(first.cleanup); t.after(second.cleanup);
  await Promise.all([first.enterPlay(0), second.enterPlay(2147483647)]);
  assert.notDeepEqual(first.sent[1].body, second.sent[1].body);
  assert.equal(first.ingress.inspect().compressionThreshold, 0);
  assert.equal(second.ingress.inspect().compressionThreshold, 2147483647);
  await first.feed(Buffer.concat([first.packet('play', 'start_configuration', {}, 0), first.packet('configuration', 'finish_configuration', {}, 0)]));
  assert.equal(first.lifecycle.inspect().configurationEpoch, 2); assert.equal(second.lifecycle.inspect().configurationEpoch, 1);
  const firstCount = first.sent.length; first.controller.abort();
  await second.feed(second.packet('play', 'keep_alive', { keepAliveId: 9007199254740993n }, 2147483647));
  assert.equal(first.sent.length, firstCount);
  assert.equal(first.lifecycle.inspect().terminal.status, 'closed');
  assert.deepEqual(sentBodies(second, 'play', 'keep_alive'), [hex('180020000000000001')]);
  healthy(second);
});

test('出站framing完成后的取消由实际write守卫拒绝，位置确认不会迟到发送', { timeout: 10000 }, async t => {
  const value = fixture({ beforeWrite(packet, owned) { if (packet.name === 'teleport_confirm') owned.controller.abort(); } });
  t.after(value.cleanup); await value.enterPlay(0);
  await value.feed(value.packet('play', 'position', position(), 0));
  assert.deepEqual(sentBodies(value, 'play', 'teleport_confirm'), []);
  assert.equal(value.lifecycle.inspect().terminal.status, 'closed');
  assert.equal(value.frameErrors.length, 1);
  assert.equal(value.frameErrors[0].code, 'packetCallbackFailed');
});

for (const state of ['login', 'configuration', 'play']) test(state + '断开以该状态理由格式解码并关闭，不产生额外控制回复', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.lifecycle.start();
  if (state !== 'login') await value.feed(value.packet('login', 'success', success()));
  if (state === 'play') await value.feed(value.packet('configuration', 'finish_configuration'));
  const before = value.sent.length;
  const name = state === 'play' ? 'kick_disconnect' : 'disconnect';
  const reason = state === 'login' ? '{"text":"测试断开"}' : tag('测试断开\0😀');
  await value.feed(value.packet(state, name, { reason }));
  assert.equal(value.sent.length, before);
  assert.equal(value.lifecycle.inspect().terminal.reason, 'serverDisconnected');
  assert.deepEqual(value.visits.at(-1).params, { reason });
  assert.deepEqual(value.frameErrors, []);
});

test('offline加密请求受控拒绝且不由候选Client自动回应', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.lifecycle.start();
  await value.feed(value.packet('login', 'encryption_begin', { serverId: '', publicKey: Buffer.from([1, 2, 3]), verifyToken: Buffer.from([1, 2, 3, 4]), shouldAuthenticate: true }));
  assert.equal(value.sent.length, 2);
  assert.equal(value.errors.length, 1); assert.equal(value.errors[0].code, 'authenticationRequired');
  assert.equal(value.lifecycle.inspect().terminal.status, 'failed');
  assert.equal(value.frameErrors.length, 1);
});

test('残缺跨状态控制包在公开parser前拒绝，生命周期不猜测下一状态', { timeout: 10000 }, async t => {
  const value = fixture(); t.after(value.cleanup); await value.lifecycle.start();
  await value.feed(framed(hex('03')));
  assert.equal(value.lifecycle.inspect().incomingState, 'login');
  assert.equal(value.sent.length, 2);
  assert.equal(value.received.length, 0);
  assert.equal(value.parsers.find(parser => parser.state === 'login' && parser.isServer === false).parses, 0);
  assert.equal(value.frameErrors.length, 1);
});

after(() => assert.equal(JSON.stringify(data.protocol), schemaBefore, '协议组合研究不修改固定公开数据。'));
