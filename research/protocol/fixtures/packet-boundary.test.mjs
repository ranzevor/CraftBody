import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../../../src/adapters/minecraft/protocolData.js';

const version = '1.21.1';
const data = minecraftData(version);
const states = ['handshaking', 'status', 'login', 'configuration', 'play'];
const directions = ['toServer', 'toClient'];
const snapshots = {
  'handshaking/toServer': [2, 'a08f4c6375b126b46ff14696ba8a0e393fedbd8637f5247ed0aecb51cd32c074'],
  'handshaking/toClient': [0, '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'],
  'status/toServer': [2, 'e0930d52d9422d3f9bbc4767d84e4e8267f71f091cd79d6ab798cb9a9c4169fe'],
  'status/toClient': [2, '270198cb841aece7d3faf26a9869eea52284742fc6e3c61632eafedd81037ab8'],
  'login/toServer': [5, 'dc2e015d3a34d32c863bb9a78d123e11f1395b173feb2093d6b054ed32e6c949'],
  'login/toClient': [6, '493ca14073bc8f6ff11701146f3490e7b4a41b11c64db86a5c8cb277a754de00'],
  'configuration/toServer': [10, '603d3582cc80937e2ad84187d3029845a73dfbbe96f8d4e3b42a2608fc3a79d8'],
  'configuration/toClient': [17, '2df60675bd6544e9339b693f6c2bb42690012159e64aff244f662599eef322ae'],
  'play/toServer': [58, 'f9dee475e19a9b8303f62a3af54bbde65df826add5df58434b5df7310d00b64f'],
  'play/toClient': [124, '7f23b4491febfe05da5f13e4b8f132021c679fe96dca739c34090778cdfdd0dc'],
};

function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function catalog(state, direction) {
  const local = data.protocol[state][direction].types;
  const fields = local.packet[1];
  const names = fields.find(field => field.name === 'name');
  const params = fields.find(field => field.name === 'params');
  assert.equal(names.type[0], 'mapper');
  assert.equal(names.type[1].type, 'varint');
  assert.equal(params.type[0], 'switch');
  assert.equal(params.type[1].compareTo, 'name');
  const pairs = Object.entries(names.type[1].mappings).map(([id, name]) => [Number(id), name]).sort((a, b) => a[0] - b[0]);
  assert.equal(new Set(pairs.map(([id]) => id)).size, pairs.length);
  assert.equal(new Set(pairs.map(([, name]) => name)).size, pairs.length);
  assert.deepEqual(Object.keys(params.type[1].fields).sort(), pairs.map(([, name]) => name).sort());
  return { pairs, branches: params.type[1].fields, types: { ...data.protocol.types, ...local } };
}

function boundary(state, direction, metrics = { encodes: 0, decodes: 0, options: [] }) {
  return createPacketBoundary({ state, direction, data,
    createSerializer: options => {
      metrics.options.push({ kind: 'serializer', ...options });
      const serializer = protocol.createSerializer(options);
      return { createPacketBuffer: packet => { metrics.encodes += 1; return serializer.createPacketBuffer(packet); }, destroy: () => serializer.destroy() };
    },
    createDeserializer: options => {
      metrics.options.push({ kind: 'deserializer', ...options });
      const parser = protocol.createDeserializer(options);
      return { parsePacketBuffer: body => { metrics.decodes += 1; return parser.parsePacketBuffer(body); }, destroy: () => parser.destroy() };
    },
  });
}

function raw(state, direction) {
  const serializer = protocol.createSerializer({ state, isServer: direction === 'toClient', version });
  const parser = protocol.createDeserializer({ state, isServer: direction === 'toServer', version, noErrorLogging: true });
  return { encode: packet => serializer.createPacketBuffer(packet), decode: body => parser.parsePacketBuffer(body), dispose: () => { serializer.destroy(); parser.destroy(); } };
}

function nativeSample(name) {
  if (['i64', 'varlong'].includes(name)) return 0n;
  if (name === 'UUID') return '01234567-89ab-4cde-8123-456789abcdef';
  if (name === 'bool') return false;
  if (name === 'string') return '';
  if (name === 'restBuffer') return Buffer.alloc(0);
  if (name === 'anonymousNbt') return { type: 'compound', value: {} };
  if (name === 'packedChunkPos') return { x: 0, z: 0 };
  if (['void', 'anonOptionalNbt'].includes(name)) return undefined;
  if (['u8', 'i8', 'i16', 'u16', 'i32', 'f32', 'f64', 'varint', 'optvarint'].includes(name)) return 0;
  throw new Error('没有明确原生类型夹具：' + name);
}

function scopeValue(path, scopes) {
  const fields = String(path).split('/');
  let level = 0;
  while (fields[0] === '..') { level += 1; fields.shift(); }
  let value = scopes[level];
  for (const field of fields) value = value?.[field];
  return value;
}

// 默认夹具覆盖全部具名包；非空集合、可选分支和业务条件另行验证。
function sample(type, types, scopes = [], depth = 0) {
  if (depth > 64) throw new Error('夹具类型递归超过上限。');
  if (typeof type === 'string') {
    if (types[type] === 'native' || !Object.hasOwn(types, type)) return nativeSample(type);
    return sample(types[type], types, scopes, depth + 1);
  }
  if (!type) return undefined;
  const [kind, args] = type;
  if (kind === 'container') {
    const value = {};
    const inner = [value, ...scopes];
    for (const field of args) {
      const generated = sample(field.type, types, inner, depth + 1);
      if (field.anon) { if (generated && typeof generated === 'object') Object.assign(value, generated); }
      else value[field.name] = generated;
    }
    return value;
  }
  if (kind === 'mapper') return Object.values(args.mappings)[0];
  if (kind === 'switch') {
    const key = String(scopeValue(args.compareTo, scopes));
    return sample(Object.hasOwn(args.fields, key) ? args.fields[key] : args.default, types, scopes, depth + 1);
  }
  if (kind === 'option') return undefined;
  if (kind === 'array' || kind === 'buffer') {
    const count = typeof args.count === 'number' ? args.count : args.count ? Number(scopeValue(args.count, scopes) ?? 0) : 0;
    if (!Number.isSafeInteger(count) || count < 0 || count > (kind === 'array' ? 16 : 4096)) throw new Error('夹具集合长度超过上限。');
    return kind === 'buffer' ? Buffer.alloc(count) : Array.from({ length: count }, () => sample(args.type, types, scopes, depth + 1));
  }
  if (kind === 'pstring') return '';
  if (kind === 'bitfield') return Object.fromEntries(args.map(field => [field.name, 0]));
  if (kind === 'bitflags') return { _value: 0 };
  if (kind === 'entityMetadataLoop') return [];
  if (kind === 'topBitSetTerminatedArray') return [sample(args.type, types, scopes, depth + 1)];
  if (kind === 'registryEntryHolder') return { [args.baseName]: 0 };
  if (kind === 'registryEntryHolderSet') return { [args.otherwise.name]: [] };
  throw new Error('没有明确结构夹具：' + kind);
}

function varint(value) {
  value >>>= 0;
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(value ? byte | 128 : byte); } while (value);
  return Buffer.from(bytes);
}

test('固定 1.21.1 数据与全部 226 个名称/编号映射快照', () => {
  assert.equal(data.version.minecraftVersion, version);
  assert.equal(data.version.version, 767);
  assert.equal(data.version.dataVersion, 3955);
  let total = 0;
  for (const state of states) for (const direction of directions) {
    const { pairs } = catalog(state, direction);
    const expected = snapshots[state + '/' + direction];
    assert.equal(pairs.length, expected[0]);
    assert.equal(digest(pairs), expected[1]);
    total += pairs.length;
  }
  assert.equal(total, 226);
});

test('全部 226 个具名包基线覆盖九个实际有定义方向', async t => {
  const before = digest(data);
  let covered = 0;
  let packets = 0;
  for (const state of states) for (const direction of directions) {
    const declaration = catalog(state, direction);
    if (!declaration.pairs.length) continue;
    await t.test(state + '/' + direction, () => {
      const metrics = { encodes: 0, decodes: 0, options: [] };
      const port = boundary(state, direction, metrics);
      const runtime = createPacketBoundary({ state, direction, data: minecraftProtocolData });
      try {
        for (const [packetId, name] of declaration.pairs) {
          const params = sample(declaration.branches[name], declaration.types) ?? {};
          const border = state==='play'&&direction==='toClient'&&['initialize_world_border','world_border_lerp_size'].includes(name);
          if(border)params.speed=0n;
          const selected=border?createPacketBoundary({state,direction,data,createDeserializer:protocol.createDeserializer}):port;
          try {
            const packet = { name, params };
            const source = structuredClone(packet);
            const body = selected.encode(packet);
            assert.ok(body.length > 0 && body.length <= 4096, name);
            const parsed = selected.decode(body);
            assert.equal(parsed.packetId, packetId, name);
            assert.equal(parsed.state, state);
            assert.equal(parsed.direction, direction);
            assert.equal(parsed.data.name, name);
            assert.equal(parsed.metadata.size, body.length);
            assert.deepEqual(selected.encode(parsed.data), body);
            const ownParsed = runtime.decode(body);
            assert.deepEqual(ownParsed.data, parsed.data, '默认物化与公开解析对照：' + name);
            assert.deepEqual(runtime.encode(ownParsed.data), body);
            assert.deepEqual(structuredClone(packet), source, name);
            packets += 1;
          }finally{if(border)selected.dispose();}
        }
        const writes = metrics.encodes;
        assert.throws(() => port.encode({ name: 'unknown_boundary_packet', params: {} }));
        assert.equal(metrics.encodes, writes, '未知名称不能进入候选 serializer');
        for (const options of metrics.options) {
          assert.equal(options.version, version);
          assert.equal(options.state, state);
          assert.equal(options.isServer, options.kind === 'serializer' ? direction === 'toClient' : direction === 'toServer');
          if (options.kind === 'deserializer') assert.equal(options.noErrorLogging, true);
          assert.equal(Object.hasOwn(options, 'customPackets'), false);
        }
      } finally { port.dispose(); port.dispose(); runtime.dispose(); }
      covered += 1;
    });
  }
  assert.equal(covered, 9);
  assert.equal(packets, 226);
  assert.equal(digest(data), before);
  t.diagnostic('226 个具名包基线均已执行；该计数不代表所有字段分支或游戏流程已验证。');
});

test('真实空方向始终拒绝，跨状态及反方向名称不能借用', () => {
  const metrics = { encodes: 0, decodes: 0, options: [] };
  const empty = boundary('handshaking', 'toClient', metrics);
  try {
    for (const name of ['set_protocol', 'legacy_server_list_ping', 'ping']) assert.throws(() => empty.encode({ name, params: {} }));
    for (const body of [Buffer.from([0]), Buffer.from([0xfe, 1]), Buffer.alloc(0)]) assert.throws(() => empty.decode(body));
    assert.equal(metrics.encodes, 0);
    assert.equal(metrics.decodes, 0);
  } finally { empty.dispose(); }
  for (const [state, direction, name] of [['status', 'toServer', 'server_info'], ['login', 'toClient', 'login_start'], ['configuration', 'toServer', 'teleport_confirm'], ['play', 'toClient', 'teleport_confirm']]) {
    const port = boundary(state, direction);
    try { assert.throws(() => port.encode({ name, params: {} })); } finally { port.dispose(); }
  }
});

test('包编号先独立验证：空、截断、负数、溢出、六字节和未知编号', () => {
  const metrics = { encodes: 0, decodes: 0, options: [] };
  const port = boundary('status', 'toServer', metrics);
  try {
    for (const body of [Buffer.alloc(0), Buffer.from([0x80]), Buffer.from([0x80, 0x80, 0x80, 0x80]), varint(-1), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x10]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x08]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0]), varint(16383)]) {
      const reads = metrics.decodes;
      assert.throws(() => port.decode(body), body.toString('hex'));
      assert.equal(metrics.decodes, reads, '非法或未知编号不能进入候选 parser');
    }
    for (const body of [Buffer.from([0]), Buffer.from([0x80, 0]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0])]) {
      const parsed = port.decode(body);
      assert.equal(parsed.packetId, 0);
      assert.equal(parsed.data.name, 'ping_start');
      assert.equal(parsed.metadata.size, body.length);
    }
    assert.throws(() => port.decode(Buffer.from([0, 1, 2, 3])));
  } finally { port.dispose(); }
});

test('独立编号门禁拒绝原始 codec 会误接受的溢出与六字节零', t => {
  const candidate = raw('status', 'toServer');
  const port = boundary('status', 'toServer');
  try {
    for (const body of [Buffer.from([0x80, 0x80, 0x80, 0x80, 0x10]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0])]) {
      const parsed = candidate.decode(body);
      assert.equal(parsed.data.name, 'ping_start');
      assert.equal(parsed.metadata.size, body.length);
      assert.throws(() => port.decode(body));
    }
  } finally { candidate.dispose(); port.dispose(); }
  t.diagnostic('名称与消费长度单独检查会漏过这两种非法编号。');
});

test('login_start 的 UUID 截断在原始 parser 前被独立字段预检拒绝', t => {
  const candidate = raw('login', 'toServer');
  const metrics={encodes:0,decodes:0,options:[]};
  const port = boundary('login', 'toServer',metrics);
  let rawAccepted = 0;
  try {
    const body = candidate.encode({ name: 'login_start', params: { username: 'CodecFixture', playerUUID: '01234567-89ab-4cde-8123-456789abcdef' } });
    for (let length = 0; length < body.length; length += 1) {
      const prefix = body.subarray(0, length);
      try {
        const parsed = candidate.decode(prefix);
        rawAccepted += 1;
        assert.ok(parsed.metadata.size > prefix.length);
        assert.match(parsed.data.params.playerUUID, /undefined|NaN/);
      } catch (error) { if (error instanceof assert.AssertionError) throw error; }
      assert.throws(() => port.decode(prefix));
    }
    assert.equal(rawAccepted, 16);
    assert.equal(metrics.decodes,0);
    assert.equal(port.decode(body).metadata.size, body.length);
    assert.equal(metrics.decodes,1);
  } finally { candidate.dispose(); port.dispose(); }
  t.diagnostic('原始 codec 接受 16 个不完整 UUID 前缀；端口全部拒绝。');
});

test('六个方向的 SignedBigInt 边界精确归一化，不转换整个 i64 为 Number', () => {
  let count = 0;
  for (const state of ['status', 'configuration', 'play']) for (const direction of directions) {
    const candidate = raw(state, direction);
    const port = boundary(state, direction);
    try {
      for (const value of [0n, 9007199254740993n, -9007199254740993n, -(1n << 63n), (1n << 63n) - 1n]) {
        const field = state === 'status' ? 'time' : 'keepAliveId';
        const packet = { name: state === 'status' ? 'ping' : 'keep_alive', params: { [field]: value } };
        const body = candidate.encode(packet);
        const original = candidate.decode(body).data.params[field];
        assert.equal(original.constructor.name, 'SignedBigInt');
        assert.equal(BigInt(original), value);
        const parsed = port.decode(body);
        assert.equal(typeof parsed.data.params[field], 'bigint');
        assert.equal(parsed.data.params[field], value);
        assert.deepEqual(port.encode(parsed.data), body);
        count += 1;
      }
    } finally { candidate.dispose(); port.dispose(); }
  }
  assert.equal(count, 30);
});

test('嵌套 i64 数组及原生 NBT long/longArray 同样逐值保真', () => {
  const port = boundary('play', 'toClient');
  const values = [-(1n << 63n), (1n << 63n) - 1n, -9007199254740993n];
  try {
    const samplePacket = { name: 'debug_sample', params: { sample: values, type: 0 } };
    const sampleBody = port.encode(samplePacket);
    const sampleParsed = port.decode(sampleBody);
    assert.deepEqual(sampleParsed.data.params.sample, values);
    const content = { type: 'compound', value: { long: { type: 'long', value: values[2] }, longs: { type: 'longArray', value: values.slice(0, 2) } } };
    const body = port.encode({ name: 'system_chat', params: { content, isActionBar: false } });
    const parsed = port.decode(body);
    assert.equal(parsed.data.params.content.value.long.value, values[2]);
    assert.deepEqual(parsed.data.params.content.value.longs.value, values.slice(0, 2));
    assert.deepEqual(port.encode(parsed.data), body);
  } finally { port.dispose(); }
});

test('合法 NBT 整数键顺序和非最短 VarInt 不要求重编码字节相等', t => {
  const status = boundary('status', 'toServer');
  const client = boundary('play', 'toClient');
  try {
    const longId = Buffer.from([0x80, 0]);
    const parsed = status.decode(longId);
    assert.equal(parsed.data.name, 'ping_start');
    assert.notDeepEqual(status.encode(parsed.data), longId);
    const tag = (name, value) => {
      const key = Buffer.from(name); const length = Buffer.alloc(2); length.writeUInt16BE(key.length);
      const number = Buffer.alloc(4); number.writeInt32BE(value);
      return Buffer.concat([Buffer.from([3]), length, key, number]);
    };
    const id = catalog('play', 'toClient').pairs.find(([, name]) => name === 'system_chat')[0];
    const body = Buffer.concat([varint(id), Buffer.from([10]), tag('2', 2), tag('1', 1), Buffer.from([0, 0])]);
    const nbt = client.decode(body);
    assert.equal(nbt.metadata.size, body.length);
    assert.equal(nbt.data.params.content.value['2'].value, 2);
    assert.equal(nbt.data.params.content.value['1'].value, 1);
    assert.notDeepEqual(client.encode(nbt.data), body);
  } finally { status.dispose(); client.dispose(); }
  t.diagnostic('重编码字节相等适用于规范夹具的保真检查，不能作为所有入站包的合法性门禁。');
});

test('restBuffer 长短变化仍是完整合法字段，不能按余字节一概拒绝', () => {
  for (const state of ['configuration', 'play']) for (const direction of directions) {
    const port = boundary(state, direction);
    try {
      const base = port.encode({ name: 'custom_payload', params: { channel: '', data: Buffer.alloc(0) } });
      for (const rest of [Buffer.from([1]), Buffer.from([1, 2, 3])]) {
        const body = Buffer.concat([base, rest]);
        const parsed = port.decode(body);
        assert.deepEqual(parsed.data.params.data, rest);
        assert.equal(parsed.metadata.size, body.length);
        assert.deepEqual(port.encode(parsed.data), body);
      }
    } finally { port.dispose(); }
  }
});

test('独立字段预检在原始 parser 前拒绝负普通数组计数', () => {
  const candidate = raw('play', 'toClient');
  const metrics = { encodes: 0, decodes: 0, options: [] };
  const port = boundary('play', 'toClient',metrics);
  try {
    const id = catalog('play', 'toClient').pairs.find(([, name]) => name === 'entity_destroy')[0];
    const body = Buffer.concat([varint(id), varint(-1)]);
    const parsed = candidate.decode(body);
    assert.equal(parsed.data.name, 'entity_destroy');
    assert.equal(parsed.metadata.size, body.length);
    assert.deepEqual(parsed.data.params.entityIds, []);
    assert.throws(()=>port.decode(body),error=>error.code==='fieldPreflight'&&error.cause.code==='invalidCount');
    assert.equal(metrics.decodes,0);
    const valid=Buffer.concat([varint(id),Buffer.from([2,1,2])]);
    assert.deepEqual(port.decode(valid).data.params.entityIds,[1,2]);
    assert.equal(metrics.decodes,1);
  } finally { candidate.dispose(); port.dispose(); }
});

function assertRecursiveRoundTrip(packet, candidate, port) {
  const source = structuredClone(packet);
  const body = candidate.encode(packet);
  const original = Buffer.from(body);
  assert.ok(body.length < 1024);
  assert.deepEqual(port.encode(packet), original);
  assert.deepEqual(structuredClone(packet), source);
  const parsed = port.decode(body);
  assert.equal(parsed.metadata.size, body.length);
  assert.deepEqual(parsed.data, source);
  assert.deepEqual(port.encode(parsed.data), original);
  assert.deepEqual(body, original);
}

test('公开递归 NBT 的 31、32、96 层输入和输出均可完整往返', () => {
  const candidate = raw('play', 'toClient');
  const port = boundary('play', 'toClient');
  try {
    for (const kind of ['compound', 'list']) for (const depth of [31, 32, 96]) {
      let nbt = { type: 'int', value: 7 };
      for (let index = 0; index < depth; index += 1) {
        nbt = kind === 'compound'
          ? { type: 'compound', value: { x: nbt } }
          : { type: 'list', value: { type: nbt.type, value: [nbt.value] } };
      }
      assertRecursiveRoundTrip({ name: 'nbt_query_response', params: { transactionId: 0, nbt } }, candidate, port);
    }
  } finally { candidate.dispose(); port.dispose(); }
});

test('递归 container Slot 组件的 13、24 层输入和输出均可完整往返', () => {
  const candidate = raw('play', 'toClient');
  const port = boundary('play', 'toClient');
  try {
    for (const depth of [13, 24]) {
      let item = { itemCount: 1, itemId: data.itemsByName.stone.id, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] };
      for (let index = 0; index < depth; index += 1) {
        item = { itemCount: 1, itemId: data.itemsByName.shulker_box.id, addedComponentCount: 1, removedComponentCount: 0, components: [{ type: 'container', data: { contents: [item] } }], removeComponents: [] };
      }
      assertRecursiveRoundTrip({ name: 'set_slot', params: { windowId: 0, stateId: 0, slot: 0, item } }, candidate, port);
    }
  } finally { candidate.dispose(); port.dispose(); }
});

test('hiddenEffect 的 56、57 层 option 链保持一致的编码与解码边界', () => {
  const candidate = raw('play', 'toClient');
  const port = boundary('play', 'toClient');
  try {
    for (const depth of [56, 57]) {
      let details = { amplifier: 0, duration: 1, ambient: false, showParticles: true, showIcon: true, hiddenEffect: undefined };
      for (let index = 0; index < depth; index += 1) {
        details = { amplifier: 0, duration: 1, ambient: false, showParticles: true, showIcon: true, hiddenEffect: details };
      }
      const item = { itemCount: 1, itemId: data.itemsByName.potion.id, addedComponentCount: 1, removedComponentCount: 0, components: [{ type: 'potion_contents', data: { potionId: undefined, customColor: undefined, customEffects: [{ id: 1, details }], customName: undefined } }], removeComponents: [] };
      assertRecursiveRoundTrip({ name: 'set_slot', params: { windowId: 0, stateId: 0, slot: 0, item } }, candidate, port);
    }
  } finally { candidate.dispose(); port.dispose(); }
});

test('错误版本拒绝，dispose 幂等且不能继续使用已释放端口', () => {
  for (const changes of [{ minecraftVersion: '1.21.2' }, { version: 768 }, { dataVersion: 3956 }]) {
    assert.throws(() => createPacketBoundary({ state: 'status', direction: 'toServer', data: { ...data, version: { ...data.version, ...changes } }, createSerializer: protocol.createSerializer, createDeserializer: protocol.createDeserializer }));
  }
  const port = boundary('status', 'toServer');
  port.dispose(); port.dispose();
  assert.throws(() => port.encode({ name: 'ping_start', params: {} }));
  assert.throws(() => port.decode(Buffer.from([0])));
});
