import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import minecraftProtocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary, PacketBoundaryError } from '../../../src/adapters/minecraft/packetBoundary.js';

const version = '1.21.1';
const protocolVersion = 767;
const dataVersion = 3955;
const data = minecraftData(version);
const states = Object.values(minecraftProtocol.states);
const directions = ['toServer', 'toClient'];
const uuid = '01234567-89ab-4cde-8123-456789abcdef';

const samples = [
  { state: 'handshaking', direction: 'toServer', name: 'set_protocol', params: { protocolVersion, serverHost: 'fixture.invalid', serverPort: 25565, nextState: 2 } },
  { state: 'status', direction: 'toServer', name: 'ping_start', params: {} },
  { state: 'status', direction: 'toServer', name: 'ping', params: { time: 9007199254740993n } },
  { state: 'status', direction: 'toClient', name: 'server_info', params: { response: JSON.stringify({ version: { name: version, protocol: protocolVersion }, players: { max: 1, online: 0 }, description: { text: '包体夹具' } }) } },
  { state: 'status', direction: 'toClient', name: 'ping', params: { time: -9007199254740993n } },
  { state: 'login', direction: 'toServer', name: 'login_start', params: { username: 'CodecFixture', playerUUID: uuid } },
  { state: 'login', direction: 'toServer', name: 'login_acknowledged', params: {} },
  { state: 'login', direction: 'toClient', name: 'success', params: { uuid, username: 'CodecFixture', properties: [], strictErrorHandling: true } },
  { state: 'login', direction: 'toClient', name: 'compress', params: { threshold: 256 } },
  { state: 'configuration', direction: 'toServer', name: 'finish_configuration', params: {} },
  { state: 'configuration', direction: 'toServer', name: 'keep_alive', params: { keepAliveId: 9007199254740993n } },
  { state: 'configuration', direction: 'toServer', name: 'pong', params: { id: -123456 } },
  { state: 'configuration', direction: 'toClient', name: 'finish_configuration', params: {} },
  { state: 'configuration', direction: 'toClient', name: 'keep_alive', params: { keepAliveId: -9007199254740993n } },
  { state: 'configuration', direction: 'toClient', name: 'ping', params: { id: 123456 } },
  { state: 'play', direction: 'toServer', name: 'keep_alive', params: { keepAliveId: 9007199254740993n } },
  { state: 'play', direction: 'toServer', name: 'position', params: { x: -12.5, y: 64, z: 10.25, onGround: true } },
  { state: 'play', direction: 'toServer', name: 'teleport_confirm', params: { teleportId: 123 } },
  { state: 'play', direction: 'toServer', name: 'chunk_batch_received', params: { chunksPerTick: 20.5 } },
  { state: 'play', direction: 'toClient', name: 'keep_alive', params: { keepAliveId: -9007199254740993n } },
  { state: 'play', direction: 'toClient', name: 'position', params: { x: -12.5, y: 64, z: 10.25, yaw: 90, pitch: -15, flags: { _value: 3, x: true, y: true, z: false, yaw: false, pitch: false }, teleportId: 123 } },
  { state: 'play', direction: 'toClient', name: 'chunk_batch_finished', params: { batchSize: 12 } },
];

function staticDataDigest() {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function packetNames(state, direction) {
  const packet = data.protocol[state]?.[direction]?.types?.packet;
  assert.equal(packet?.[0], 'container');
  const nameField = packet[1].find(field => field.name === 'name');
  assert.equal(nameField?.type?.[0], 'mapper');
  return new Set(Object.values(nameField.type[1].mappings));
}

function rawCodec(state, direction) {
  assert.ok(states.includes(state));
  assert.ok(directions.includes(direction));
  const serializer = minecraftProtocol.createSerializer({ version, state, isServer: direction === 'toClient' });
  const deserializer = minecraftProtocol.createDeserializer({ version, state, isServer: direction === 'toServer', noErrorLogging: true });
  return {
    encode: packet => serializer.createPacketBuffer(packet),
    decode: body => deserializer.parsePacketBuffer(body),
    dispose: () => { serializer.destroy(); deserializer.destroy(); },
  };
}

function normalizePacket(packet) {
  const params = { ...packet.params };
  for (const field of ['time', 'keepAliveId']) {
    if (!Object.hasOwn(params, field) || typeof params[field] === 'bigint') continue;
    const value = params[field];
    if (!Array.isArray(value) || value.length !== 2 || !value.every(part => Number.isInteger(part) && part >= -2147483648 && part <= 2147483647)) {
      throw new TypeError('i64解码值需要完整的高低32位。');
    }
    params[field] = BigInt.asIntN(64, (BigInt(value[0]) << 32n) | BigInt(value[1] >>> 0));
  }
  return { name: packet.name, params };
}

function strictBoundary(state, direction) {
  return createPacketBoundary({state,direction,data,createSerializer:minecraftProtocol.createSerializer,createDeserializer:minecraftProtocol.createDeserializer});
}

test('公开根入口、固定包版本和 Java 1.21.1 数据一致', async t => {
  const protocolEntry = import.meta.resolve('minecraft-protocol');
  const dataEntry = import.meta.resolve('minecraft-data');
  const protocolFile = new URL('../package.json', protocolEntry);
  const dataFile = new URL('./package.json', dataEntry);
  const protocolManifest = JSON.parse(await readFile(protocolFile, 'utf8'));
  const dataManifest = JSON.parse(await readFile(dataFile, 'utf8'));
  assert.equal(protocolManifest.name, 'minecraft-protocol');
  assert.equal(dataManifest.name, 'minecraft-data');
  assert.equal(new URL(protocolManifest.main, protocolFile).href, protocolEntry);
  assert.equal(new URL(dataManifest.main, dataFile).href, dataEntry);
  assert.equal(protocolManifest.version, '1.68.0');
  assert.equal(dataManifest.version, '3.117.0');
  assert.deepEqual(Object.keys(minecraftProtocol).sort(), ['Client', 'Server', 'createClient', 'createDeserializer', 'createSerializer', 'createServer', 'defaultVersion', 'ping', 'states', 'supportedVersions'].sort());
  for (const key of ['Client', 'Server', 'createClient', 'createServer', 'createSerializer', 'createDeserializer', 'ping']) assert.equal(typeof minecraftProtocol[key], 'function');
  assert.deepEqual(minecraftProtocol.states, { HANDSHAKING: 'handshaking', STATUS: 'status', LOGIN: 'login', CONFIGURATION: 'configuration', PLAY: 'play' });
  assert.ok(minecraftProtocol.supportedVersions.includes(version));
  assert.ok(data);
  assert.equal(data.version.minecraftVersion, version);
  assert.equal(data.version.version, protocolVersion);
  assert.equal(data.version.dataVersion, dataVersion);
  assert.equal(minecraftData.versionsByMinecraftVersion.pc[version].version, protocolVersion);
  assert.equal(minecraftData.versionsByMinecraftVersion.pc[version].dataVersion, dataVersion);
  assert.equal(minecraftData(version), data);
  for (const key of ['protocol', 'blocks', 'items', 'recipes', 'blockCollisionShapes']) assert.ok(data[key]);
  assert.ok(data.blocksByName.stone);
  assert.ok(data.itemsByName.stone);
  t.diagnostic('库默认版本=' + minecraftProtocol.defaultVersion + '；本夹具全部 codec 显式固定为 1.21.1/767/3955。');
});

test('九个有定义方向的代表包完整往返，公开数据和输入均未改写', async t => {
  const before = staticDataDigest();
  let covered = 0;
  let packets = 0;
  for (const state of states) for (const direction of directions) {
    const names = packetNames(state, direction);
    if (!names.size) continue;
    await t.test(state + '/' + direction, () => {
      const selected = samples.filter(sample => sample.state === state && sample.direction === direction);
      assert.ok(selected.length > 0);
      const raw = rawCodec(state, direction);
      const strict = strictBoundary(state, direction);
      try {
        for (const sample of selected) {
          assert.ok(names.has(sample.name));
          const packet = { name: sample.name, params: sample.params };
          const source = structuredClone(packet);
          const encoded = raw.encode(packet);
          assert.ok(Buffer.isBuffer(encoded));
          const parsed = raw.decode(encoded);
          assert.deepEqual(normalizePacket(parsed.data), packet);
          assert.equal(parsed.metadata.size, encoded.length);
          assert.deepEqual(parsed.buffer, encoded);
          assert.deepEqual(parsed.fullBuffer, encoded);
          assert.deepEqual(raw.encode(parsed.data), encoded);
          assert.deepEqual(strict.encode(packet), encoded);
          assert.deepEqual(strict.decode(encoded).data, packet);
          assert.deepEqual(packet, source);
          packets++;
        }
      } finally { raw.dispose(); strict.dispose(); }
      covered++;
    });
  }
  assert.equal(covered, 9);
  assert.equal(packets, 22);
  assert.equal(staticDataDigest(), before);
  assert.equal(minecraftData(version), data);
  t.diagnostic('22个代表包覆盖9个实际有定义的状态/方向；codec创建、往返及严格边界均未改写公开数据快照。');
});

test('signed i64 原始 SignedBigInt 表示与 BigInt 边界归一化均精确保留64位', t => {
  let count = 0;
  for (const state of ['status', 'configuration', 'play']) for (const direction of directions) {
    const raw = rawCodec(state, direction);
    try {
      for (const value of [0n, 9007199254740993n, -9007199254740993n, -(1n << 63n), (1n << 63n) - 1n]) {
        const field = state === 'status' ? 'time' : 'keepAliveId';
        const packet = { name: state === 'status' ? 'ping' : 'keep_alive', params: { [field]: value } };
        const body = raw.encode(packet);
        const parsed = raw.decode(body);
        const rawValue = parsed.data.params[field];
        assert.equal(typeof rawValue, 'object');
        assert.equal(rawValue.constructor.name, 'SignedBigInt');
        assert.ok(Array.isArray(rawValue));
        assert.equal(BigInt(rawValue), value);
        assert.equal(normalizePacket(parsed.data).params[field], value);
        assert.equal(parsed.metadata.size, body.length);
        count++;
      }
    } finally { raw.dispose(); }
  }
  assert.equal(count, 30);
  t.diagnostic('原始i64解码为SignedBigInt高低32位对象；6个方向各5个值共30次，经BigInt精确归一化，64位整体值不转为Number。');
});

test('上游原始未知包实际被接受；严格边界拒绝未知 ID 和未知名称', t => {
  const unknownId = Buffer.from([0xff, 0x7f]);
  let count = 0;
  for (const state of states) for (const direction of directions) {
    const raw = rawCodec(state, direction);
    const strict = strictBoundary(state, direction);
    try {
      const parsed = raw.decode(unknownId);
      assert.equal(parsed.data.name, 16383);
      assert.equal(parsed.data.params, undefined);
      assert.equal(parsed.metadata.size, unknownId.length);
      assert.deepEqual(raw.encode({ name: 'unknown_admission_packet', params: {} }), Buffer.from([0]));
      assert.throws(() => strict.decode(unknownId), PacketBoundaryError);
      assert.throws(() => strict.encode({ name: 'unknown_admission_packet', params: {} }), PacketBoundaryError);
      count++;
    } finally { raw.dispose(); strict.dispose(); }
  }
  assert.equal(count, 10);
  t.diagnostic('准入缺口：原始codec在10个方向接受未知ID=16383，并把未知名称编码为00；后续端口必须先检查状态/方向具名白名单，再检查解码name。');
});

test('handshaking/toClient 为真实空定义，原始数字结果不构成有效包', t => {
  assert.equal(packetNames('handshaking', 'toClient').size, 0);
  const raw = rawCodec('handshaking', 'toClient');
  const strict = strictBoundary('handshaking', 'toClient');
  try {
    for (const body of [Buffer.from([0]), Buffer.from([0xff, 0x7f]), Buffer.from([0, 1, 2])]) {
      const parsed = raw.decode(body);
      assert.equal(typeof parsed.data.name, 'number');
      assert.equal(parsed.data.params, undefined);
      assert.throws(() => strict.decode(body), PacketBoundaryError);
    }
    for (const name of ['set_protocol', 'ping', 'finish_configuration']) {
      assert.throws(() => strict.encode({ name, params: {} }), PacketBoundaryError);
    }
    assert.throws(() => strict.decode(Buffer.alloc(0)), PacketBoundaryError);
  } finally { raw.dispose(); strict.dispose(); }
  t.diagnostic('空定义方向始终被严格边界拒绝；原始codec返回的数字包名不能作为可用方向的证据。');
});

test('代表包每个截断前缀的原始拒绝与严格边界拒绝分别核验', t => {
  let rejected = 0;
  let accepted = 0;
  for (const sample of samples) {
    const raw = rawCodec(sample.state, sample.direction);
    const strict = strictBoundary(sample.state, sample.direction);
    try {
      const valid = raw.encode({ name: sample.name, params: sample.params });
      for (let length = 0; length < valid.length; length++) {
        const truncated = valid.subarray(0, length);
        let parsed;
        let readError;
        try { parsed = raw.decode(truncated); } catch (error) { readError = error; }
        if (readError) {
          assert.equal(readError.partialReadError, true);
          rejected++;
        } else {
          accepted++;
          assert.equal(sample.state + '/' + sample.direction + '/' + sample.name, 'login/toServer/login_start');
          assert.equal(parsed.metadata.size, valid.length);
          assert.ok(parsed.metadata.size > truncated.length);
          assert.match(parsed.data.params.playerUUID, /undefined|NaN/);
        }
        assert.throws(() => strict.decode(truncated));
      }
    } finally { raw.dispose(); strict.dispose(); }
  }
  assert.equal(accepted, 16);
  assert.ok(rejected > 0);
  t.diagnostic('22个代表包的'+ rejected +'个截断前缀抛partialReadError；另16个login_start截断前缀被原始codec接受，消费长度越过输入且UUID含undefined/NaN。严格边界拒绝全部前缀。');
});

test('上游原始解析接受余字节并报告较小消费长度；严格边界拒绝余字节', t => {
  let count = 0;
  for (const sample of samples) {
    const raw = rawCodec(sample.state, sample.direction);
    const strict = strictBoundary(sample.state, sample.direction);
    try {
      const packet = { name: sample.name, params: sample.params };
      const body = raw.encode(packet);
      const withExtra = Buffer.concat([body, Buffer.from([0x01, 0x02, 0x03])]);
      const parsed = raw.decode(withExtra);
      assert.deepEqual(normalizePacket(parsed.data), packet);
      assert.equal(parsed.metadata.size, body.length);
      assert.equal(parsed.fullBuffer.length, body.length + 3);
      assert.equal(parsed.buffer.length, body.length);
      assert.throws(() => strict.decode(withExtra), error => error instanceof PacketBoundaryError && error.code === 'fieldPreflight' && error.cause.code === 'trailingBytes');
      count++;
    } finally { raw.dispose(); strict.dispose(); }
  }
  assert.equal(count, 22);
  t.diagnostic('准入缺口：22个代表包都接受3个余字节；metadata.size小于输入长度。独立字段门禁在候选parser前拒绝这些余字节。');
});

test('严格白名单拒绝其他状态或反方向已有的具名包', () => {
  const cases = [
    ['status', 'toServer', 'server_info'],
    ['login', 'toServer', 'success'],
    ['login', 'toClient', 'login_start'],
    ['configuration', 'toServer', 'teleport_confirm'],
    ['play', 'toClient', 'teleport_confirm'],
    ['play', 'toServer', 'chunk_batch_finished'],
  ];
  for (const [state, direction, name] of cases) {
    const strict = strictBoundary(state, direction);
    try {
      assert.equal(packetNames(state, direction).has(name), false);
      assert.throws(() => strict.encode({ name, params: {} }), PacketBoundaryError);
    } finally { strict.dispose(); }
  }
});
