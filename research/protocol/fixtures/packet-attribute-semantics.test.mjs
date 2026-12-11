import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary, PacketBoundaryError } from '../../../src/adapters/minecraft/packetBoundary.js';
import { fromWirePacketParameters, toWirePacketParameters } from '../../../src/adapters/minecraft/packetSemantics.js';

const data = minecraftData('1.21.1');
const name = 'entity_update_attributes';
const packetMappings = data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
const packetId = Number(Object.keys(packetMappings).find(key => packetMappings[key] === name));
const schemaBefore = JSON.stringify(data.protocol);

// 期望来自官方制品研究表，独立于生产属性导出与候选的旧 mapper。
const evidence = readFileSync(new URL('../player-java-1.21.1.md', import.meta.url), 'utf8');
const tableStart = evidence.indexOf('| ID | key |');
const tableEnd = evidence.indexOf('## 固定公开属性 mapper 反例', tableStart);
assert.ok(tableStart >= 0 && tableEnd > tableStart);
const official = [...evidence.slice(tableStart, tableEnd).matchAll(/^\| (\d+) \| ([a-z][a-z0-9_.]*) \|/gm)]
  .map(match => ({ id: Number(match[1]), key: match[2] }));
assert.equal(official.length, 31);
assert.deepEqual(official.map(entry => entry.id), Array.from({ length: 31 }, (_, index) => index));
assert.equal(new Set(official.map(entry => entry.key)).size, 31);

function varint(value) {
  const bytes = [];
  value >>>= 0;
  do { const part = value & 127; value >>>= 7; bytes.push(part | (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}
function string(value) {
  const bytes = Buffer.from(value, 'utf8');
  return Buffer.concat([varint(bytes.length), bytes]);
}
function double(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value);
  return bytes;
}
function property(wireId, value = 2.125, modifiers = []) {
  return Buffer.concat([
    Buffer.isBuffer(wireId) ? wireId : varint(wireId), double(value), varint(modifiers.length),
    ...modifiers.map(modifier => Buffer.concat([
      string(modifier.uuid), double(modifier.amount),
      Buffer.isBuffer(modifier.operation) ? modifier.operation : varint(modifier.operation),
    ])),
  ]);
}
function wire(properties, entityId = 300) {
  return Buffer.concat([varint(packetId), varint(entityId), varint(properties.length), ...properties]);
}
function packet(properties, entityId = 300) {
  return { name, params: { entityId, properties } };
}
function rawParser() {
  return protocol.createDeserializer({ state: 'play', isServer: false, version: '1.21.1', noErrorLogging: true });
}
function boundary(publicEncoder) {
  return createPacketBoundary({
    data, state: 'play', direction: 'toClient',
    createSerializer: publicEncoder ? protocol.createSerializer : undefined,
    createDeserializer: protocol.createDeserializer,
  });
}
function assertSchemaUnchanged() {
  assert.equal(JSON.stringify(data.protocol), schemaBefore);
}
function assertRecovery(port) {
  const body = wire([property(21, 0.125)]);
  const decoded = port.decode(body);
  assert.equal(decoded.data.params.properties[0].key, official[21].key);
  assert.deepEqual(port.encode(decoded.data), body);
}
async function bothEncoders(t, work) {
  for (const publicEncoder of [false, true]) {
    await t.test(publicEncoder ? '真实公开 serializer' : '自有 encoder', () => {
      const port = boundary(publicEncoder);
      try { work(port); assertSchemaUnchanged(); } finally { port.dispose(); }
    });
  }
}

test('手工属性 wire 的全部 31 编号在双编码路径映射官方 key，规范名称与数字均精确往返',
  { timeout: 10000 }, async t => {
    await bothEncoders(t, port => {
      for (const entry of official) {
        const value = entry.id + 0.125;
        const body = wire([property(entry.id, value)]);
        const original = Buffer.from(body);
        const decoded = port.decode(body);
        assert.equal(decoded.data.name, name);
        assert.equal(decoded.metadata.size, body.length);
        assert.equal(decoded.data.params.entityId, 300);
        assert.deepEqual(decoded.data.params.properties, [{ key: entry.key, value, modifiers: [] }]);
        assert.deepEqual(port.encode(decoded.data), body);
        assert.deepEqual(body, original);

        const source = packet([{ key: entry.key, value, modifiers: [] }]);
        const snapshot = structuredClone(source);
        assert.deepEqual(port.encode(source), body);
        assert.deepEqual(source, snapshot);
        const numeric = packet([{ key: entry.id, value, modifiers: [] }]);
        const numericBefore = structuredClone(numeric);
        assert.deepEqual(port.encode(numeric), body);
        assert.deepEqual(numeric, numericBefore);
      }
    });
  });

test('真实公开旧 mapper 的 7/13/18/21 反例由边界修正，候选输出与共享 schema 保持原值',
  { timeout: 10000 }, async t => {
    const failures = [
      { id: 7, old: 'player.entity_interaction_range' },
      { id: 13, old: 'generic.knockback_resistance' },
      { id: 18, old: 'generic.safe_fall_distance' },
      { id: 21, old: 'generic.step_height' },
    ];
    const parser = rawParser();
    try {
      await bothEncoders(t, port => {
        for (const entry of failures) {
          const body = wire([property(entry.id)]);
          const candidate = parser.parsePacketBuffer(body);
          assert.equal(candidate.data.params.properties[0].key, entry.old);
          assert.notEqual(entry.old, official[entry.id].key);
          const before = structuredClone(candidate.data.params);
          const adapted = fromWirePacketParameters('play', 'toClient', name, candidate.data.params);
          assert.equal(adapted.properties[0].key, official[entry.id].key);
          assert.deepEqual(candidate.data.params, before);
          assert.equal(port.decode(body).data.params.properties[0].key, official[entry.id].key);
          assert.deepEqual(port.encode(packet([{ key: official[entry.id].key, value: 2.125, modifiers: [] }])), body);
          assert.deepEqual(candidate.data.params, before);
        }
      });
    } finally { parser.destroy(); }
    assertSchemaUnchanged();
  });

test('未知非负 signed32 属性 ID 保持数字，包括 VarInt 边界与双向失败后的恢复',
  { timeout: 10000 }, async t => {
    const parser = rawParser();
    try {
      await bothEncoders(t, port => {
        for (const rawId of [31, 127, 128, 2147483647]) {
          const body = wire([property(rawId, -2.5)]);
          assert.equal(parser.parsePacketBuffer(body).data.params.properties[0].key, rawId);
          const decoded = port.decode(body);
          assert.deepEqual(decoded.data.params.properties, [{ key: rawId, value: -2.5, modifiers: [] }]);
          assert.deepEqual(port.encode(decoded.data), body);
          const source = packet([{ key: rawId, value: -2.5, modifiers: [] }]);
          const before = structuredClone(source);
          assert.deepEqual(port.encode(source), body);
          assert.deepEqual(source, before);
        }
        assertRecovery(port);
      });
    } finally { parser.destroy(); }
  });

test('多个属性和重复编号保持线序，256 个 modifier 资源字符串与合法操作 0..2 保真',
  { timeout: 10000 }, async t => {
    const modifiers = Array.from({ length: 256 }, (_, index) => ({
      uuid: index % 2 ? `minecraft:equipment/operation_${index}` : `craftbody:test.operation-${index}`,
      amount: (index - 128) / 16,
      operation: index % 3,
    }));
    const definitions = [
      { id: 7, value: -3.25, modifiers: [] },
      { id: 21, value: 0.10000000149011612, modifiers },
      { id: 31, value: 17.5, modifiers: [{ uuid: 'minecraft:movement_speed', amount: -0, operation: 0 }] },
      { id: 7, value: 4.5, modifiers: [{ uuid: 'craftbody:path/test-2', amount: 0.125, operation: 2 }] },
      { id: 2147483647, value: 0, modifiers: [] },
    ];
    const expected = definitions.map(entry => ({
      key: official[entry.id]?.key ?? entry.id, value: entry.value, modifiers: structuredClone(entry.modifiers),
    }));
    const body = wire(definitions.map(entry => property(entry.id, entry.value, entry.modifiers)), 2147483647);
    await bothEncoders(t, port => {
      const original = Buffer.from(body);
      const decoded = port.decode(body);
      assert.equal(decoded.metadata.size, body.length);
      assert.equal(decoded.data.params.entityId, 2147483647);
      assert.deepEqual(decoded.data.params.properties, expected);
      assert.ok(Object.is(decoded.data.params.properties[2].modifiers[0].amount, -0));
      assert.deepEqual(port.encode(decoded.data), body);
      assert.deepEqual(body, original);
      const source = packet(structuredClone(expected), 2147483647);
      const before = structuredClone(source);
      assert.deepEqual(port.encode(source), body);
      assert.deepEqual(source, before);
      const empty = wire([]);
      assert.deepEqual(port.decode(empty).data.params.properties, []);
      assert.deepEqual(port.encode(packet([])), empty);
    });
  });

test('属性语义仅作用于 play/toClient 指定包；其他状态方向和具名包不借用映射', () => {
  const params = { entityId: 300, properties: [{ key: 'generic.step_height', value: 0.5, modifiers: [] }] };
  const before = structuredClone(params);
  for (const state of ['handshaking', 'status', 'login', 'configuration']) {
    assert.equal(fromWirePacketParameters(state, 'toClient', name, params), params);
    assert.equal(toWirePacketParameters(state, 'toClient', name, params), params);
  }
  assert.equal(fromWirePacketParameters('play', 'toServer', name, params), params);
  assert.equal(toWirePacketParameters('play', 'toServer', name, params), params);
  for (const otherName of ['entity_metadata', 'attributes', 'unrelated']) {
    assert.equal(fromWirePacketParameters('play', 'toClient', otherName, params), params);
    assert.equal(toWirePacketParameters('play', 'toClient', otherName, params), params);
  }
  assert.deepEqual(params, before);
  assertSchemaUnchanged();
});

test('坏 key 在编码前拒绝，原参数不变且同一双编码端口可继续处理有效包',
  { timeout: 10000 }, async t => {
    await bothEncoders(t, port => {
      const badKeys = [-1, -2147483648, 2147483648, 1.5, NaN, Infinity, -Infinity,
        'unknown.attribute', '31', '', null, undefined, true, false, {}, [], 1n];
      for (const key of badKeys) {
        const source = packet([{ key, value: 0.5, modifiers: [] }]);
        const before = structuredClone(source);
        assert.throws(() => port.encode(source),
          error => error instanceof PacketBoundaryError && error.code === 'packetSemantics');
        assert.deepEqual(source, before);
        assertRecovery(port);
      }
      for (const properties of [null, undefined, {}, [{ value: 0.5, modifiers: [] }]]) {
        const source = packet(properties);
        const before = structuredClone(source);
        assert.throws(() => port.encode(source), error => error instanceof PacketBoundaryError);
        assert.deepEqual(source, before);
        assertRecovery(port);
      }
    });
  });

test('负 signed32 入站编号拒绝；截断、溢出和余字节不修改原 wire，失败后完整恢复',
  { timeout: 10000 }, async t => {
    const modifier = { uuid: 'minecraft:movement_speed', amount: 0.125, operation: 0 };
    const good = wire([property(21, 0.1, [modifier])]);
    const malformed = [
      wire([property(-1)]),
      wire([property(-2147483648)]),
      wire([property(2147483648)]),
      wire([property(Buffer.from([128, 128, 128, 128, 16]))]),
      wire([property(Buffer.from([128, 128, 128, 128, 128, 0]))]),
      Buffer.concat([good, Buffer.from([0])]),
      Buffer.concat([good, Buffer.from([255, 0])]),
      ...Array.from({ length: good.length }, (_, length) => good.subarray(0, length)),
    ];
    await bothEncoders(t, port => {
      for (const body of malformed) {
        const original = Buffer.from(body);
        assert.throws(() => port.decode(body), error => error instanceof PacketBoundaryError);
        assert.deepEqual(body, original);
        assertRecovery(port);
      }
      assert.deepEqual(port.encode(port.decode(good).data), good);
    });
  });

test('属性 base 和 modifier.amount 的 -0/规范 NaN/双向 Infinity f64 保真，双编码路径不作领域 sanitize',
  { timeout: 10000 }, async t => {
    // 仅使用明确的规范 NaN 字节；不声称任意 NaN payload 可逐位重编码。
    const cases = [
      { value: -0, hex: '8000000000000000' },
      { value: NaN, hex: '7ff8000000000000' },
      { value: Infinity, hex: '7ff0000000000000' },
      { value: -Infinity, hex: 'fff0000000000000' },
    ];
    const modifierId = 'craftbody:f64/edge';
    const parser = rawParser();
    try {
      await bothEncoders(t, port => {
        for (const [baseIndex, base] of cases.entries()) {
          for (const [amountIndex, amount] of cases.entries()) {
            const operation = (baseIndex + amountIndex) % 3;
            const body = wire([Buffer.concat([
              varint(0), Buffer.from(base.hex, 'hex'), varint(1),
              string(modifierId), Buffer.from(amount.hex, 'hex'), varint(operation),
            ])]);
            const original = Buffer.from(body);
            const candidate = parser.parsePacketBuffer(body).data.params.properties[0];
            assert.ok(Object.is(candidate.value, base.value));
            assert.ok(Object.is(candidate.modifiers[0].amount, amount.value));
            assert.equal(candidate.modifiers[0].operation, operation);

            const decoded = port.decode(body);
            const attribute = decoded.data.params.properties[0];
            assert.equal(attribute.key, official[0].key);
            assert.ok(Object.is(attribute.value, base.value));
            assert.ok(Object.is(attribute.modifiers[0].amount, amount.value));
            assert.equal(attribute.modifiers[0].uuid, modifierId);
            assert.equal(attribute.modifiers[0].operation, operation);
            assert.equal(decoded.metadata.size, body.length);
            assert.deepEqual(port.encode(decoded.data), body);

            const source = packet([{
              key: official[0].key, value: base.value,
              modifiers: [{ uuid: modifierId, amount: amount.value, operation }],
            }]);
            const before = structuredClone(source);
            assert.deepEqual(port.encode(source), body);
            assert.deepEqual(source, before);
            assert.deepEqual(body, original);
          }
        }
      });
    } finally { parser.destroy(); }
    assertSchemaUnchanged();
  });

// 官方 aga$a.<clinit>16–32 使用 buu$a.e；buu$a.<clinit>54–82 为 ZERO→idMapper。
// ByteBufCodecs.idMapper 的 yv$15.decode 0–10 读取 VarInt，encode 11–13 写 VarInt。
test('手工 VarInt 操作的负数与未知 ID 归为 0，后继 modifier/property 完整且出站仅写规范 0..2',
  { timeout: 10000 }, async t => {
    const operations = [
      { raw: 0, canonical: 0 }, { raw: 1, canonical: 1 }, { raw: 2, canonical: 2 },
      { raw: -1, canonical: 0 }, { raw: -128, canonical: 0 }, { raw: 3, canonical: 0 },
      { raw: 127, canonical: 0 }, { raw: 128, canonical: 0 }, { raw: 255, canonical: 0 },
      { raw: 16384, canonical: 0 }, { raw: -2147483648, canonical: 0 }, { raw: 2147483647, canonical: 0 },
    ];
    await bothEncoders(t, port => {
      for (const entry of operations) {
        const modifiers = [
          { uuid: 'minecraft:operation/raw', amount: -0, operation: entry.raw },
          { uuid: 'craftbody:after_operation', amount: 0.375, operation: 2 },
        ];
        const tail = { uuid: 'minecraft:tail', amount: 0.0625, operation: 1 };
        const body = wire([property(21, 0.25, modifiers), property(7, 0.5, [tail]), property(31, 0.75)]);
        const original = Buffer.from(body);
        const expected = packet([
          { key: official[21].key, value: 0.25, modifiers: [
            { uuid: 'minecraft:operation/raw', amount: -0, operation: entry.canonical },
            { uuid: 'craftbody:after_operation', amount: 0.375, operation: 2 },
          ] },
          { key: official[7].key, value: 0.5, modifiers: [tail] },
          { key: 31, value: 0.75, modifiers: [] },
        ]);
        const canonical = wire([
          property(21, 0.25, expected.params.properties[0].modifiers), property(7, 0.5, [tail]), property(31, 0.75),
        ]);
        const decoded = port.decode(body);
        assert.equal(decoded.metadata.size, body.length);
        assert.deepEqual(decoded.data, expected);
        assert.ok(Object.is(decoded.data.params.properties[0].modifiers[0].amount, -0));
        assert.deepEqual(port.encode(decoded.data), canonical);
        assert.deepEqual(port.encode(expected), canonical);
        assert.deepEqual(port.decode(canonical).data, expected);
        assert.deepEqual(body, original);
      }
    });
  });

test('操作零的 1..5 字节 VarInt 消费保留后继 modifier 与属性，规范输出不复制非最短 wire',
  { timeout: 10000 }, async t => {
    const zeros = ['00', '8000', '808000', '80808000', '8080808000'];
    const first = { uuid: 'minecraft:zero', amount: 0.5, operation: 0 };
    const second = { uuid: 'craftbody:after_zero', amount: 0.375, operation: 2 };
    const tail = { uuid: 'minecraft:next_property', amount: -0.0625, operation: 1 };
    const expected = packet([
      { key: official[0].key, value: 2.125, modifiers: [first, second] },
      { key: official[21].key, value: 0.125, modifiers: [tail] },
    ]);
    const canonical = wire([property(0, 2.125, [first, second]), property(21, 0.125, [tail])]);
    await bothEncoders(t, port => {
      for (const hex of zeros) {
        const body = wire([
          property(0, 2.125, [{ ...first, operation: Buffer.from(hex, 'hex') }, second]),
          property(21, 0.125, [tail]),
        ]);
        const original = Buffer.from(body);
        const decoded = port.decode(body);
        assert.equal(decoded.metadata.size, body.length);
        assert.deepEqual(decoded.data, expected);
        const encoded = port.encode(decoded.data);
        assert.deepEqual(encoded, canonical);
        assert.equal(encoded.length, body.length - (hex.length / 2 - 1));
        assert.deepEqual(port.decode(encoded).data, expected);
        assert.deepEqual(body, original);
      }
    });
  });

test('原公开 i8 操作 schema 保留直接反例：未知 3 不归零、多字节 128 丢义及零后的 modifier 错位', () => {
  const fields = data.protocol.play.toClient.types.packet_entity_update_attributes[1];
  const attributes = fields.find(field => field.name === 'properties').type[1].type[1];
  const modifiers = attributes.find(field => field.name === 'modifiers').type[1].type[1];
  assert.equal(modifiers.find(field => field.name === 'operation').type, 'i8');
  const parser = rawParser();
  try {
    const unknown = wire([property(0, 2.125, [{ uuid: 'minecraft:a', amount: 0.5, operation: 3 }])]);
    const direct = parser.parsePacketBuffer(unknown);
    assert.equal(direct.data.params.properties[0].modifiers[0].operation, 3);
    assert.equal(direct.metadata.size, unknown.length);

    const multi = wire([property(0, 2.125, [{ uuid: 'minecraft:a', amount: 0.5, operation: 128 }])]);
    const lost = parser.parsePacketBuffer(multi);
    assert.equal(lost.data.params.properties[0].modifiers[0].operation, -128);
    assert.equal(lost.metadata.size, multi.length - 1);

    const shifted = wire([property(0, 2.125, [
      { uuid: 'minecraft:a', amount: 0.5, operation: Buffer.from([128, 0]) },
      { uuid: 'minecraft:b', amount: 0.25, operation: 2 },
    ])]);
    const wrong = parser.parsePacketBuffer(shifted);
    assert.equal(wrong.data.params.properties[0].modifiers[0].operation, -128);
    assert.equal(wrong.data.params.properties[0].modifiers[1].uuid, '');
    assert.ok(wrong.metadata.size < shifted.length);
  } finally { parser.destroy(); }
  assertSchemaUnchanged();
});

test('坏 canonical 操作在双编码路径拒绝，结构无关字段不变且有效 modifier 立即恢复',
  { timeout: 10000 }, async t => {
    const good = wire([property(0, 2.125, [{ uuid: 'minecraft:recovery', amount: 0.5, operation: 2 }])]);
    await bothEncoders(t, port => {
      for (const operation of [-1, 3, 127, 128, 255, 16384, -2147483648, 2147483647, 2147483648,
        1.5, NaN, Infinity, -Infinity, undefined, null, '0', 'add_value', true, false, {}, [], 1n]) {
        const source = packet([{ key: official[0].key, value: 2.125,
          modifiers: [{ uuid: 'minecraft:recovery', amount: 0.5, operation }] }]);
        const before = structuredClone(source);
        assert.throws(() => port.encode(source), error => error instanceof PacketBoundaryError);
        assert.deepEqual(source, before);
        assert.deepEqual(port.encode(port.decode(good).data), good);
      }
    });
  });

test('操作 VarInt 的截断、32 位溢出与六字节拒绝，同一双编码端口完整恢复',
  { timeout: 10000 }, async t => {
    const malformed = ['80', '8080', '808080', '80808080', '8080808080',
      '8080808010', 'ffffffff10', '808080808000'];
    const good = wire([property(0, 2.125, [{ uuid: 'minecraft:recovery', amount: 0.5, operation: 1 }])]);
    await bothEncoders(t, port => {
      for (const hex of malformed) {
        const body = wire([property(0, 2.125, [{
          uuid: 'minecraft:recovery', amount: 0.5, operation: Buffer.from(hex, 'hex'),
        }])]);
        const original = Buffer.from(body);
        assert.throws(() => port.decode(body), error => error instanceof PacketBoundaryError);
        assert.deepEqual(body, original);
        assert.deepEqual(port.encode(port.decode(good).data), good);
      }
    });
  });
