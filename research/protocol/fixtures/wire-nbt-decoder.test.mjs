import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary, PacketBoundaryError } from '../../../src/adapters/minecraft/packetBoundary.js';
import { createWireEncoder } from '../../../src/adapters/minecraft/wireEncoder.js';
import { createWirePreflight } from '../../../src/adapters/minecraft/wirePreflight.js';
import { createWireCursor, WireReadError } from '../../../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../../../src/adapters/minecraft/wireNbt.js';

const version = '1.21.1';
const data = minecraftData(version);
const schemaBefore = JSON.stringify(data.protocol);
const text = value => ({ type: 'string', value });
const byte = value => ({ type: 'byte', value });
const compound = entries => ({ type: 'compound', value: Object.fromEntries(entries) });
const collision = compound([['\ud800', byte(1)], ['\udc00', byte(2)]]);
const specialNames = compound([['__proto__', byte(1)], ['constructor', byte(2)]]);
const fixedCollisionHex = '0a010003eda08001010003edb0800200';
const fixedSpecialNamesHex = '0a0100095f5f70726f746f5f5f0101000b636f6e7374727563746f720200';

function hex(value) { return Buffer.from(value.replaceAll(' ', ''), 'hex'); }
function query(value) { return hex('6e00' + value); }
function at(value, path) { return path.reduce((current, key) => current[key], value); }
function sameNbt(actual, expected) { assert.deepEqual(structuredClone(actual), structuredClone(expected)); }
function item(components) {
  return { itemCount: 1, itemId: data.itemsByName.stone.id, addedComponentCount: components.length, removedComponentCount: 0, components, removeComponents: [] };
}

function ports(state = 'play') {
  const types = { ...data.protocol.types, ...data.protocol[state].toClient.types };
  const writer = createWireEncoder({ types, root: 'packet' });
  const grammar = createWirePreflight({ types, root: 'packet' });
  const traces = [];
  const boundary = createPacketBoundary({ state, direction: 'toClient', data, createDeserializer: options => {
    const parser = protocol.createDeserializer(options);
    return {
      parsePacketBuffer(body) {
        const parsed = parser.parsePacketBuffer(body);
        traces.push({ parsed, params: parsed.data.params, before: structuredClone(parsed), body, bytes: Buffer.from(body) });
        return parsed;
      },
      destroy: () => parser.destroy(),
    };
  } });
  function unchanged(trace) {
    assert.equal(trace.parsed.data.params, trace.params, 'NBT重建不能替换公开parser的原params。');
    assert.deepEqual(structuredClone(trace.parsed), trace.before, '公开parser的原始结果保持不变。');
    assert.deepEqual(trace.body, trace.bytes, '公开parser接收的包体副本保持不变。');
  }
  function decode(body) {
    const before = Buffer.from(body);
    const calls=traces.length;
    const decoded = boundary.decode(body);
    const direct=decoded.data.name==='entity_metadata';
    const trace=direct?null:traces.at(-1);
    if(direct)assert.equal(traces.length,calls,'metadata不调用候选parser。');else{assert.ok(trace);unchanged(trace);}
    assert.deepEqual(body, before, '调用方的原始包体保持不变。');
    assert.equal(decoded.metadata.size, body.length);
    return { decoded, candidate: trace?.parsed.data.params??null, trace };
  }
  function encode(packet) {
    const before = structuredClone(packet);
    const body = writer.encode(packet);
    assert.deepEqual(structuredClone(packet), before);
    assert.deepEqual(boundary.encode(packet), body);
    assert.ok(body.length > 0 && body.length < 65536, '研究输入保持有界。');
    return body;
  }
  function projections(body, paths, values) {
    const result = grammar.validate(body);
    assert.equal(result.size, body.length);
    assert.deepEqual(result.nbts.map(root => root.path), paths);
    for (let index = 0; index < paths.length; index += 1) {
      const root = result.nbts[index];
      assert.ok(Number.isSafeInteger(root.offset) && root.offset >= 1);
      assert.ok(Number.isSafeInteger(root.size) && root.size >= 1 && root.offset + root.size <= body.length);
      if (values) sameNbt(root.value, values[index]);
      const cursor = createWireCursor(body.subarray(root.offset, root.offset + root.size));
      const value = readWireNbt(cursor, { optional: root.value === undefined, materialize: true });
      cursor.expectEnd();
      sameNbt(value, root.value);
    }
    return result.nbts;
  }
  return { boundary, writer, grammar, traces, decode, encode, projections, unchanged, dispose: () => { writer.dispose(); boundary.dispose(); } };
}

function withPorts(run, state = 'play') {
  const port = ports(state);
  try { return run(port); } finally { port.dispose(); }
}

test('公开数据固定Java 1.21.1 / 767 / 3955，直接NBT包编号保持6e', () => {
  assert.equal(data.version.minecraftVersion, version);
  assert.equal(data.version.version, 767);
  assert.equal(data.version.dataVersion, 3955);
  const names = data.protocol.play.toClient.types.packet[1].find(field => field.name === 'name').type[1].mappings;
  assert.equal(names['0x6e'], 'nbt_query_response');
});

const textCases = [
  ['NUL', '080002c080', '\0', '\ufffd'.repeat(2)],
  ['emoji', '080006eda0bdedb880', '😀', '\ufffd'.repeat(6)],
  ['孤立高代理项', '080003eda080', '\ud800', '\ufffd'.repeat(3)],
  ['孤立低代理项', '080003edb080', '\udc00', '\ufffd'.repeat(3)],
  ['混合UTF16单元', '08001641c080c2a2e4b8adeda0bdedb880eda08058edb0805a', 'A\0¢中😀\ud800X\udc00Z', 'A' + '\ufffd'.repeat(2) + '¢中' + '\ufffd'.repeat(9) + 'X' + '\ufffd'.repeat(3) + 'Z'],
];
for (const [name, nbtHex, expected, lossy] of textCases) test('固定hex保留' + name + '，公开parser丢义单独表征', () => withPorts(port => {
  const body = query(nbtHex);
  const roots = port.projections(body, [['params', 'nbt']], [text(expected)]);
  assert.equal(roots[0].offset, 2);
  assert.equal(roots[0].size, body.length - 2);
  const { decoded, candidate } = port.decode(body);
  assert.deepEqual(candidate.nbt, text(lossy));
  assert.deepEqual(decoded.data.params, { transactionId: 0, nbt: text(expected) });
}));

for (const [name, nbtHex, expected] of [
  ['单字节NUL', '08000100', '\0'],
  ['两字节非最短ASCII', '080002c181', 'A'],
  ['三字节非最短NUL', '080003e08080', '\0'],
  ['两字节上界', '080002dfbf', '\u07ff'],
  ['UTF16单元上界', '080003efbfbf', '\uffff'],
]) test('Java readUTF合法' + name + '保持原UTF16值', () => withPorts(port => {
  const body = query(nbtHex);
  const { decoded } = port.decode(body);
  assert.deepEqual(decoded.data.params.nbt, text(expected));
}));

test('不同原始名称即使被公开parser合并，整棵NBT仍保留两个字段', () => withPorts(port => {
  const body = query(fixedCollisionHex);
  const { decoded, candidate, trace } = port.decode(body);
  assert.deepEqual(Object.keys(candidate.nbt.value), ['\ufffd'.repeat(3)]);
  assert.deepEqual(candidate.nbt.value['\ufffd'.repeat(3)], byte(2));
  assert.deepEqual(decoded.data.params.nbt, collision);
  assert.deepEqual(Object.keys(decoded.data.params.nbt.value), ['\ud800', '\udc00']);
  decoded.data.params.nbt.value['\ud800'].value = 9;
  port.unchanged(trace);
  assert.deepEqual(port.decode(body).decoded.data.params.nbt, collision, '重复解码不继承上次调用方改动。');
}));

test('__proto__/constructor均为自有数据字段，替换先于候选原型归一化', () => withPorts(port => {
  const body = query(fixedSpecialNamesHex);
  const { decoded, candidate, trace } = port.decode(body);
  assert.equal(Object.hasOwn(candidate.nbt.value, '__proto__'), false);
  const candidatePrototype = Object.getPrototypeOf(candidate.nbt.value);
  assert.deepEqual(candidatePrototype, byte(1));
  assert.deepEqual(candidate.nbt.value.constructor, byte(2));
  assert.deepEqual(decoded.data.params.nbt, specialNames);
  assert.equal(Object.getPrototypeOf(decoded.data.params.nbt.value), Object.prototype);
  assert.equal(Object.hasOwn(decoded.data.params.nbt.value, '__proto__'), true);
  assert.equal(Object.hasOwn(decoded.data.params.nbt.value, 'constructor'), true);
  assert.equal(Object.getPrototypeOf(candidate.nbt.value), candidatePrototype);
  port.unchanged(trace);
}));

test('合法重复同名按Java Compound语义由后值覆盖，跨类型也保留后值', () => withPorts(port => {
  const body = query('0a0100016101080001610002c08000');
  const { decoded, candidate } = port.decode(body);
  assert.deepEqual(candidate.nbt, compound([['a', text('\ufffd'.repeat(2))]]));
  assert.deepEqual(decoded.data.params.nbt, compound([['a', text('\0')]]));
}));

const nestedHex = [
  '0a',
  '01000161ff',
  '020001628000',
  '0300016380000000',
  '040001648000000000000000',
  '050001653fa00000',
  '06000166c002000000000000',
  '070001670000000380007f',
  '080001680008c080eda0bdedb880',
  '090001690a00000002080001780003eda08000080001780003edb08000',
  '0a00016a0900017109000000020100000002ff0108000000010002c08000',
  '0b00016b0000000380000000000000007fffffff',
  '0c00016c00000003800000000000000000000000000000007fffffffffffffff',
  '00',
].join('');
const nestedNbt = compound([
  ['a', byte(-1)], ['b', { type: 'short', value: -32768 }], ['c', { type: 'int', value: -2147483648 }],
  ['d', { type: 'long', value: -(1n << 63n) }], ['e', { type: 'float', value: 1.25 }], ['f', { type: 'double', value: -2.25 }],
  ['g', { type: 'byteArray', value: [-128, 0, 127] }], ['h', text('\0😀')],
  ['i', { type: 'list', value: { type: 'compound', value: [Object.fromEntries([['x', text('\ud800')]]), Object.fromEntries([['x', text('\udc00')]])] } }],
  ['j', compound([['q', { type: 'list', value: { type: 'list', value: [{ type: 'byte', value: [-1, 1] }, { type: 'string', value: ['\0'] }] } }]])],
  ['k', { type: 'intArray', value: [-2147483648, 0, 2147483647] }],
  ['l', { type: 'longArray', value: [-(1n << 63n), 0n, (1n << 63n) - 1n] }],
]);

test('独立固定嵌套hex物化全部12种tag，默认预检完整消费同一输入', () => {
  const body = hex(nestedHex);
  const before = Buffer.from(body);
  const materialized = createWireCursor(body);
  sameNbt(readWireNbt(materialized, { materialize: true }), nestedNbt);
  materialized.expectEnd();
  const structural = createWireCursor(body);
  assert.equal(readWireNbt(structural), undefined);
  structural.expectEnd();
  assert.deepEqual(body, before);
});

test('独立固定hex包含全部12种tag及嵌套List/Compound，64位和三类数组完整保留', () => withPorts(port => {
  const body = query(nestedHex);
  const { decoded, candidate } = port.decode(body);
  assert.equal(candidate.nbt.value.h.value, '\ufffd'.repeat(8));
  assert.deepEqual(decoded.data.params.nbt, nestedNbt);
  port.projections(body, [['params', 'nbt']], [nestedNbt]);
  assert.deepEqual(port.encode(decoded.data), body, '本夹具固定顺序与位模式能够逐字节重现。');
}));

for (const [name, nbtHex, expected] of [
  ['Byte', '01ff', byte(-1)],
  ['Short', '028000', { type: 'short', value: -32768 }],
  ['Int', '0380000000', { type: 'int', value: -2147483648 }],
  ['Long', '048000000000000000', { type: 'long', value: -(1n << 63n) }],
  ['Float', '053fa00000', { type: 'float', value: 1.25 }],
  ['Double', '06c002000000000000', { type: 'double', value: -2.25 }],
  ['ByteArray', '070000000380007f', { type: 'byteArray', value: [-128, 0, 127] }],
  ['String', '080002c080', text('\0')],
  ['List', '090100000002ff01', { type: 'list', value: { type: 'byte', value: [-1, 1] } }],
  ['Compound', '0a080001730002c08000', compound([['s', text('\0')]])],
  ['IntArray', '0b0000000380000000000000007fffffff', { type: 'intArray', value: [-2147483648, 0, 2147483647] }],
  ['LongArray', '0c00000003800000000000000000000000000000007fffffffffffffff', { type: 'longArray', value: [-(1n << 63n), 0n, (1n << 63n) - 1n] }],
]) test('固定匿名NBT根' + name + '从原始wire恢复', () => withPorts(port => {
  const body = query(nbtHex);
  assert.deepEqual(port.decode(body).decoded.data.params.nbt, expected);
}));

for (const [elementByte, elementType] of [['00', 'end'], ['01', 'byte'], ['0d', 13], ['7f', 127], ['80', 128], ['ff', 255]]) {
  test('合法空List元素类型0x' + elementByte + '完整保留，候选signed字节差异单独表征', () => withPorts(port => {
    const body = query('09' + elementByte + '00000000');
    const expected = { type: 'list', value: { type: elementType, value: [] } };
    const { decoded, candidate } = port.decode(body);
    const candidateType = typeof elementType === 'number' && elementType >= 128 ? elementType - 256 : elementType;
    assert.deepEqual(candidate.nbt, { type: 'list', value: { type: candidateType, value: [] } });
    assert.deepEqual(decoded.data.params.nbt, expected);
    port.projections(body, [['params', 'nbt']], [expected]);
    assert.deepEqual(port.encode(decoded.data), body);
  }));
}

test('普通root00为end，optional00为缺失；默认读取只预检文本且不物化', () => {
  for (const optional of [false, true]) {
    const cursor = createWireCursor(hex('00'));
    const result = readWireNbt(cursor, { optional, materialize: true });
    if (optional) assert.equal(result, undefined);
    else assert.deepEqual(result, { type: 'end', value: undefined });
    cursor.expectEnd();
  }
  const cursor = createWireCursor(hex('080006eda0bdedb880'));
  assert.equal(readWireNbt(cursor), undefined);
  cursor.expectEnd();
});

test('公开包普通root00与optional00按原生NBT字段语义恢复', () => withPorts(port => {
    const ordinary = hex('6c0000');
    const parsed = port.decode(ordinary);
    assert.deepEqual(parsed.decoded.data.params, { content: { type: 'end', value: undefined }, isActionBar: false });
    port.projections(ordinary, [['params', 'content']], [{ type: 'end', value: undefined }]);
    const absent = query('00');
    assert.deepEqual(port.decode(absent).decoded.data.params, { transactionId: 0, nbt: undefined });
    port.projections(absent, [['params', 'nbt']], [undefined]);
}));

test('configuration注册表数组和option分支按各自路径替换完整NBT', () => withPorts(port => {
  const packet = { name: 'registry_data', params: { id: 'minecraft:test', entries: [
    { key: 'minecraft:collision', value: collision },
    { key: 'minecraft:nul', value: text('\0') },
    { key: 'minecraft:absent', value: undefined },
    { key: 'minecraft:end', value: { type: 'end', value: undefined } },
  ] } };
  const body = port.encode(packet);
  const { decoded, candidate } = port.decode(body);
  assert.deepEqual(candidate.entries[0].value.value['\ufffd'.repeat(3)], byte(2));
  assert.deepEqual(decoded.data, packet);
  port.projections(body, [['params', 'entries', 0, 'value'], ['params', 'entries', 1, 'value'], ['params', 'entries', 3, 'value']], [collision, text('\0'), { type: 'end', value: undefined }]);
}, 'configuration'));

test('Slot匿名switch经八层container组件与lore数组投影，optional空根保持缺失', () => withPorts(port => {
  let deepItem = item([{ type: 'custom_data', data: specialNames }, { type: 'lore', data: [text('\0😀'), undefined, text('\udc00')] }]);
  const nestedPath = ['params', 'item'];
  for (let level = 0; level < 8; level += 1) {
    deepItem = item([{ type: 'container', data: { contents: [deepItem] } }]);
    nestedPath.push('components', 0, 'data', 'contents', 0);
  }
  const packet = { name: 'set_slot', params: { windowId: 0, stateId: 1, slot: 2, item: deepItem } };
  const body = port.encode(packet);
  const { decoded } = port.decode(body);
  assert.deepEqual(decoded.data, packet);
  const base = [...nestedPath, 'components'];
  port.projections(body, [[...base, 0, 'data'], [...base, 1, 'data', 0], [...base, 1, 'data', 1], [...base, 1, 'data', 2]], [specialNames, text('\0😀'), undefined, text('\udc00')]);
}));

test('metadata循环、optional、嵌套Slot和内联holder中的NBT与VarLong均按路径恢复', () => withPorts(port => {
  const packet = { name: 'entity_metadata', params: { entityId: 7, metadata: [
    { key: 0, type: 'component', value: text('😀') },
    { key: 1, type: 'optional_component', value: undefined },
    { key: 2, type: 'optional_component', value: text('\ud800') },
    { key: 3, type: 'compound_tag', value: collision },
    { key: 4, type: 'item_stack', value: item([{ type: 'custom_data', data: specialNames }]) },
    { key: 5, type: 'painting_variant', value: { variantData: { width: 2, height: 3, assetId: 'minecraft:test', title: text('\0'), author: text('\udc00') } } },
    { key: 6, type: 'long', value: 1n << 40n },
    { key: 7, type: 'int', value: -5 },
  ] } };
  const body = port.encode(packet);
  const { decoded } = port.decode(body);
  const raw=protocol.createDeserializer({version,state:'play',isServer:false,noErrorLogging:true});
  try{assert.equal(raw.parsePacketBuffer(Buffer.from(body)).data.params.metadata[0].value.value,'\ufffd'.repeat(6));}finally{raw.destroy();}
  assert.deepEqual(decoded.data, packet);
  const base = ['params', 'metadata'];
  port.projections(body, [[...base, 0, 'value'], [...base, 2, 'value'], [...base, 3, 'value'], [...base, 4, 'value', 'components', 0, 'data'], [...base, 5, 'value', 'variantData', 'title'], [...base, 5, 'value', 'variantData', 'author']], [text('😀'), text('\ud800'), collision, specialNames, text('\0'), text('\udc00')]);
}));

test('profileless_chat内联ChatTypesHolder与外层多个NBT各自保持完整文本', () => withPorts(port => {
  const packet = { name: 'profileless_chat', params: {
    message: collision,
    type: { data: { chat: { translationKey: 'chat.test', parameters: [], style: specialNames }, narration: { translationKey: 'narration.test', parameters: [], style: text('\0') } } },
    name: text('😀'), target: text('\ud800'),
  } };
  const body = port.encode(packet);
  const { decoded } = port.decode(body);
  assert.deepEqual(decoded.data, packet);
  port.projections(body, [['params', 'message'], ['params', 'type', 'data', 'chat', 'style'], ['params', 'type', 'data', 'narration', 'style'], ['params', 'name'], ['params', 'target']], [collision, specialNames, text('\0'), text('😀'), text('\ud800')]);
}));

test('区块匿名坐标与方块实体数组恢复各自NBT且二进制输出独立', () => withPorts(port => {
  const chunkData = Buffer.from([1, 2, 3]);
  const packet = { name: 'map_chunk', params: {
    x: -1, z: 2, heightmaps: nestedNbt, chunkData,
    blockEntities: [{ x: 2, z: 3, y: -32, type: 1, nbtData: specialNames }, { x: 4, z: 5, y: 64, type: 2, nbtData: undefined }],
    skyLightMask: [], blockLightMask: [], emptySkyLightMask: [], emptyBlockLightMask: [], skyLight: [], blockLight: [],
  } };
  const body = port.encode(packet);
  const { decoded, candidate, trace } = port.decode(body);
  assert.deepEqual(decoded.data, packet);
  port.projections(body, [['params', 'heightmaps'], ['params', 'blockEntities', 0, 'nbtData'], ['params', 'blockEntities', 1, 'nbtData']], [nestedNbt, specialNames, undefined]);
  assert.notEqual(decoded.data.params.chunkData, candidate.chunkData);
  assert.notEqual(decoded.data.params.chunkData, chunkData);
  decoded.data.params.chunkData.fill(9);
  assert.deepEqual(chunkData, Buffer.from([1, 2, 3]));
  port.unchanged(trace);
}));

test('equipment终止数组项中Slot匿名字段的NBT投影包含正确数组下标', () => withPorts(port => {
  const packet = { name: 'entity_equipment', params: { entityId: 7, equipments: [
    { slot: 0, item: item([{ type: 'custom_name', data: text('\0') }]) },
    { slot: 5, item: item([{ type: 'custom_data', data: collision }]) },
  ] } };
  const body = port.encode(packet);
  assert.deepEqual(port.decode(body).decoded.data, packet);
  port.projections(body, [['params', 'equipments', 0, 'item', 'components', 0, 'data'], ['params', 'equipments', 1, 'item', 'components', 0, 'data']], [text('\0'), collision]);
}));

for (const [name, nbtHex] of [
  ['独立续字节', '08000180'], ['非法首字节', '080001ff'],
  ['四字节普通UTF8', '080004f09f9880'], ['两字节序列缺少续字节', '080001c0'],
  ['三字节序列缺少第三字节', '080002e080'], ['错误两字节续字节', '080002c041'],
  ['错误三字节续字节', '080003e08041'], ['字符串长度截断', '080002c0'],
  ['Compound名称非法UTF', '0a010001ff0100'], ['Compound名称长度截断', '0a01000361'],
  ['非法根类型', '0d'], ['缺少Compound终止', '0a0100016101'],
  ['负ByteArray计数', '07ffffffff'], ['负IntArray计数', '0bffffffff'], ['负LongArray计数', '0cffffffff'],
  ['负List计数', '0901ffffffff'], ['非空List使用end', '090000000001'], ['非空List使用未知类型', '097f00000001'],
  ['截断IntArray载荷', '0b0000000200000001'], ['截断LongArray载荷', '0c0000000100000000'],
]) test('畸形NBT' + name + '在公开parser前拒绝，后续合法解码可恢复', () => withPorts(port => {
  const body = query(nbtHex);
  const before = Buffer.from(body);
  assert.throws(() => port.boundary.decode(body), error => error instanceof PacketBoundaryError && error.code === 'fieldPreflight' && error.cause instanceof WireReadError);
  assert.equal(port.traces.length, 0, '畸形字段不能调用公开parser。');
  assert.deepEqual(body, before);
  assert.deepEqual(port.decode(query('080002c080')).decoded.data.params.nbt, text('\0'));
}));

test('节点预算超限的合法ByteArray先拒绝分配与公开parser调用', () => withPorts(port => {
  const body = Buffer.concat([hex('6e000700040001'), Buffer.alloc(262145)]);
  assert.throws(() => port.boundary.decode(body), error => error instanceof PacketBoundaryError && error.code === 'fieldPreflight' && error.cause instanceof WireReadError && error.cause.code === 'nodeLimit');
  assert.equal(port.traces.length, 0);
}));

test('结构预检模式同样拒绝畸形modifiedUTF8，不静默跳过文本', () => {
  const cursor = createWireCursor(hex('080004f09f9880'));
  assert.throws(() => readWireNbt(cursor), error => error instanceof WireReadError);
});

after(() => assert.equal(JSON.stringify(data.protocol), schemaBefore, '全部研究输入不修改固定公开schema。'));
