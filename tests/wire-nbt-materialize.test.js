import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireCursor, WireReadError, wireCursorLimits } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';

/** @param {string} type @param {unknown} value */
function tag(type, value) { return { type, value }; }

/** @param {string|Buffer} input @param {{optional?:boolean,materialize?:boolean}} [options] @param {Parameters<typeof createWireCursor>[1]} [limits] */
function read(input, options = { materialize: true }, limits = {}) {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'hex') : input;
  const saved = Buffer.from(bytes);
  const cursor = createWireCursor(bytes, limits);
  const value = readWireNbt(cursor, options);
  assert.equal(cursor.remaining, 0);
  assert.deepEqual(bytes, saved);
  return { value, snapshot: cursor.inspect() };
}

/** @param {string|Buffer} input @param {string} code */
function rejected(input, code) {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'hex') : input;
  const saved = Buffer.from(bytes);
  for (const materialize of [false, true]) {
    assert.throws(() => readWireNbt(createWireCursor(bytes), { materialize }), error => error instanceof WireReadError && error.code === code);
    assert.deepEqual(bytes, saved);
  }
}

const roots = [
  { hex: '0180', value: tag('byte', -128) },
  { hex: '028000', value: tag('short', -32768) },
  { hex: '0380000000', value: tag('int', -2147483648) },
  { hex: '048000000000000000', value: tag('long', -(1n << 63n)) },
  { hex: '053fc00000', value: tag('float', 1.5) },
  { hex: '068000000000000000', value: tag('double', -0) },
  { hex: '070000000400ff7f80', value: tag('byteArray', [0, -1, 127, -128]) },
  { hex: '080006e4bda0e5a5bd', value: tag('string', '你好') },
  { hex: '09030000000200000001ffffffff', value: tag('list', { type: 'int', value: [1, -1] }) },
  { hex: '0a010001610700', value: tag('compound', { a: tag('byte', 7) }) },
  { hex: '0b000000027fffffff80000000', value: tag('intArray', [2147483647, -2147483648]) },
  { hex: '0c000000027fffffffffffffff8000000000000000', value: tag('longArray', [(1n << 63n) - 1n, -(1n << 63n)]) },
];

test('十二种匿名根由独立固定字节物化，默认预检仍返回undefined', () => {
  for (const { hex, value } of roots) {
    assert.deepEqual(read(hex).value, value);
    assert.equal(read(hex, {}).value, undefined);
    assert.equal(read(hex, { materialize: false }).value, undefined);
  }
});

test('普通根00物化为EndTag，optional00保留缺失且不占节点', () => {
  for (const optional of [false, true]) {
    assert.equal(read('00', { optional }).value, undefined);
    const result = read('00', { optional, materialize: true }, { maxNodes: 0 });
    assert.deepEqual(result.value, optional ? undefined : tag('end', undefined));
    assert.equal(result.snapshot.nodes, 0);
  }
  assert.deepEqual(read('00').value, { type: 'end', value: undefined });
  assert.throws(() => read('00', { materialize: true }, { maxSteps: 0 }), { code: 'stepLimit' });
});

test('整数有符号边界和超过Number精度的Long均保持原值', () => {
  const values = [
    ['017f', tag('byte', 127)],
    ['027fff', tag('short', 32767)],
    ['037fffffff', tag('int', 2147483647)],
    ['040020000000000001', tag('long', 9007199254740993n)],
    ['047fffffffffffffff', tag('long', (1n << 63n) - 1n)],
    ['04ffffffffffffffff', tag('long', -1n)],
    ['0c000000030020000000000001ffffffffffffffff8000000000000000', tag('longArray', [9007199254740993n, -1n, -(1n << 63n)])],
  ];
  for (const [hex, value] of values) assert.deepEqual(read(/** @type {string} */ (hex)).value, value);
});

test('浮点特殊值与负零不经JSON或普通整数转换', () => {
  const values = [
    ['0500000000', tag('float', 0)],
    ['0580000000', tag('float', -0)],
    ['057f800000', tag('float', Infinity)],
    ['05ff800000', tag('float', -Infinity)],
    ['057fc00001', tag('float', NaN)],
    ['067ff0000000000000', tag('double', Infinity)],
    ['06fff0000000000000', tag('double', -Infinity)],
    ['067ff8000000000001', tag('double', NaN)],
  ];
  for (const [hex, value] of values) assert.deepEqual(read(/** @type {string} */ (hex)).value, value);
});

test('List的十二类成员均返回原始载荷而非重复tag包装', () => {
  const values = [
    ['090100000002807f', { type: 'byte', value: [-128, 127] }],
    ['0902000000018000', { type: 'short', value: [-32768] }],
    ['09030000000180000000', { type: 'int', value: [-2147483648] }],
    ['0904000000010020000000000001', { type: 'long', value: [9007199254740993n] }],
    ['0905000000013fc00000', { type: 'float', value: [1.5] }],
    ['0906000000018000000000000000', { type: 'double', value: [-0] }],
    ['09070000000100000002ff80', { type: 'byteArray', value: [[-1, -128]] }],
    ['0908000000020002c0800003eda080', { type: 'string', value: ['\u0000', '\ud800'] }],
    ['0909000000010800000002000161000162', { type: 'list', value: [{ type: 'string', value: ['a', 'b'] }] }],
    ['090a00000001030001610000000100', { type: 'compound', value: [{ a: tag('int', 1) }] }],
    ['090b00000001000000027fffffff80000000', { type: 'intArray', value: [[2147483647, -2147483648]] }],
    ['090c00000002000000020000000000000001ffffffffffffffff00000000', { type: 'longArray', value: [[1n, -1n], []] }],
  ];
  for (const [hex, value] of values) assert.deepEqual(read(/** @type {string} */ (hex)).value, tag('list', value));
});

test('空List全部字节类型保留，已知类型返回名称而未知类型返回数字', () => {
  const names = ['end', 'byte', 'short', 'int', 'long', 'float', 'double', 'byteArray', 'string', 'list', 'compound', 'intArray', 'longArray'];
  for (let type = 0; type <= 255; type += 1) {
    const result = read(Buffer.from([9, type, 0, 0, 0, 0]));
    assert.deepEqual(result.value, tag('list', { type: names[type] ?? type, value: [] }));
    assert.equal(result.snapshot.nodes, 1);
  }
});

test('modified UTF8保留NUL、编码边界、配对和孤立代理UTF16单元', () => {
  const values = [
    ['080002c080', '\u0000'],
    ['0800017f', '\u007f'],
    ['080002c280', '\u0080'],
    ['080002dfbf', '\u07ff'],
    ['080003e0a080', '\u0800'],
    ['080006eda0bdedb880', '😀'],
    ['080003eda080', '\ud800'],
    ['080003edb080', '\udc00'],
    ['080010c0807fc280dfbfe0a080eda080edb080', '\u0000\u007f\u0080\u07ff\u0800\ud800\udc00'],
  ];
  for (const [hex, value] of values) assert.deepEqual(read(hex).value, tag('string', value));
});

test('Java readUTF合法的原始00与非最短二三字节表示仍保留字符', () => {
  const values = [
    ['08000100', '\u0000'],
    ['080003e08080', '\u0000'],
    ['080002c081', '\u0001'],
    ['080003e08081', '\u0001'],
    ['080002c1bf', '\u007f'],
    ['080003e09fbf', '\u07ff'],
  ];
  for (const [hex, value] of values) assert.deepEqual(read(hex).value, tag('string', value));
});

test('原始UTF16名称不同的Compound字段全部保留，包括NUL与代理项', () => {
  const hex = '0a010003eda08001010003edb08002010006eda0bdedb88003010002c0800400';
  const expected = tag('compound', {
    ['\ud800']: tag('byte', 1),
    ['\udc00']: tag('byte', 2),
    ['😀']: tag('byte', 3),
    ['\u0000']: tag('byte', 4),
  });
  assert.deepEqual(read(hex).value, expected);
  const value = /** @type {any} */ (read(hex).value).value;
  assert.deepEqual(Object.keys(value), ['\ud800', '\udc00', '😀', '\u0000']);
});

test('合法同名后一值覆盖，__proto__、constructor与空名称保持真实自有字段', () => {
  const hex = '0a' +
    '0100095f5f70726f746f5f5f01' +
    '01000b636f6e7374727563746f7202' +
    '010008746f537472696e6703' +
    '01000004' +
    '0200095f5f70726f746f5f5f0102' +
    '00';
  const value = /** @type {any} */ (read(hex).value).value;
  assert.deepEqual(Object.keys(value), ['__proto__', 'constructor', 'toString', '']);
  for (const [key, expected] of [
    ['__proto__', tag('short', 258)], ['constructor', tag('byte', 2)],
    ['toString', tag('byte', 3)], ['', tag('byte', 4)],
  ]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, /** @type {string} */ (key));
    assert.ok(descriptor && Object.hasOwn(descriptor, 'value'));
    assert.equal(descriptor.get, undefined);
    assert.equal(descriptor.enumerable, true);
    assert.deepEqual(descriptor.value, expected);
  }
  assert.equal(Object.hasOwn(Object.prototype, 'type'), false);
  assert.deepEqual(read('0a0100010101010002c08102010003e080810300').value, tag('compound', { ['\u0001']: tag('byte', 3) }));
});

test('错误modified UTF8在文本与名称中均拒绝，不产生替换字符', () => {
  const payloads = ['80', 'ff', 'f09f9880', 'c041', 'e08041', 'c0', 'e080', 'e041', 'e1807f'];
  for (const hex of payloads) {
    const bytes = Buffer.from(hex, 'hex');
    const length = Buffer.from([0, bytes.length]);
    rejected(Buffer.concat([Buffer.from([8]), length, bytes]), 'invalidMutf8');
    rejected(Buffer.concat([Buffer.from([10, 1]), length, bytes, Buffer.from([7, 0])]), 'invalidMutf8');
  }
});

test('合法MUTF8根与名称的全部截断前缀拒绝并保持输入', () => {
  for (const hex of ['080002c080', '080006eda0bdedb880', '0a010003eda08001010003edb0800200']) {
    const bytes = Buffer.from(hex, 'hex');
    for (let length = 0; length < bytes.length; length += 1) rejected(bytes.subarray(0, length), 'truncated');
  }
});

test('u16最大文本与名称按字节长度读取，并计入字符步骤预算', () => {
  const text = Buffer.alloc(65535, 65);
  const stringRoot = Buffer.concat([Buffer.from([8, 255, 255]), text]);
  const result = read(stringRoot);
  assert.deepEqual(result.value, tag('string', 'A'.repeat(65535)));
  assert.ok(result.snapshot.steps >= 131070);
  const compoundRoot = Buffer.concat([Buffer.from([10, 1, 255, 255]), text, Buffer.from([7, 0])]);
  assert.deepEqual(read(compoundRoot).value, tag('compound', { ['A'.repeat(65535)]: tag('byte', 7) }));
  assert.throws(() => read(stringRoot, { materialize: true }, { maxSteps: 65535 }), { code: 'stepLimit' });
});

/** @param {number} depth @param {Buffer} [leaf] */
function compoundChain(depth, leaf = Buffer.from('01000007', 'hex')) {
  const parts = [Buffer.from([10])];
  for (let index = 1; index < depth; index += 1) parts.push(Buffer.from('0a0000', 'hex'));
  return Buffer.concat([...parts, leaf, Buffer.alloc(depth)]);
}

/** @param {number} depth */
function listChain(depth) {
  const parts = [Buffer.from([9])];
  for (let index = 1; index < depth; index += 1) parts.push(Buffer.from('0900000001', 'hex'));
  return Buffer.concat([...parts, Buffer.from('010000000107', 'hex')]);
}

test('512层Compound和List物化无需递归，513层与嵌套空容器拒绝', () => {
  let compound = /** @type {any} */ (read(compoundChain(512)).value);
  for (let index = 0; index < 512; index += 1) {
    assert.equal(compound.type, 'compound');
    assert.deepEqual(Object.keys(compound.value), ['']);
    compound = compound.value[''];
  }
  assert.deepEqual(compound, tag('byte', 7));
  let list = /** @type {any} */ (read(listChain(512)).value).value;
  for (let index = 1; index < 512; index += 1) {
    assert.equal(list.type, 'list');
    assert.equal(list.value.length, 1);
    list = list.value[0];
  }
  assert.deepEqual(list, { type: 'byte', value: [7] });
  rejected(compoundChain(513), 'nbtDepthLimit');
  rejected(listChain(513), 'nbtDepthLimit');
  const emptyList = Buffer.from('090000ff00000000', 'hex');
  assert.equal(read(compoundChain(511, emptyList)).snapshot.nodes, 512);
  rejected(compoundChain(512, emptyList), 'nbtDepthLimit');
  assert.equal(read(compoundChain(512, Buffer.from('07000000000001ff', 'hex'))).snapshot.nodes, 514);
});

test('物化保留空数组和空Compound，负计数及未知非空载荷拒绝', () => {
  for (const [hex, expected] of [
    ['0700000000', tag('byteArray', [])],
    ['0b00000000', tag('intArray', [])],
    ['0c00000000', tag('longArray', [])],
    ['0a00', tag('compound', {})],
  ]) assert.deepEqual(read(/** @type {string} */ (hex)).value, expected);
  for (const hex of ['07ffffffff', '0bffffffff', '0cffffffff', '0901ffffffff']) rejected(hex, 'invalidCount');
  rejected('090000000001', 'invalidNbtList');
  for (const type of [13, 127, 255]) {
    rejected(Buffer.from([type]), 'invalidNbtTag');
    rejected(Buffer.from([10, type]), 'invalidNbtTag');
    rejected(Buffer.from([9, type, 0, 0, 0, 1]), 'invalidNbtTag');
  }
});

test('最大合法ByteArray物化为独立有符号数字数组，根也计入对象预算', () => {
  const length = wireCursorLimits.maxNodes - 1;
  const prefix = Buffer.from([7, 0, 0, 0, 0]);
  prefix.writeInt32BE(length, 1);
  const input = Buffer.concat([prefix, Buffer.alloc(length, 255)]);
  const result = read(input);
  const value = /** @type {any} */ (result.value).value;
  assert.ok(Array.isArray(value));
  assert.equal(Buffer.isBuffer(value), false);
  assert.equal(value.length, length);
  assert.equal(value[0], -1);
  assert.equal(value.at(-1), -1);
  assert.equal(result.snapshot.nodes, wireCursorLimits.maxNodes);
  assert.throws(() => read(input, { materialize: true }, { maxNodes: length }), { code: 'nodeLimit' });
});

test('预检和物化的节点及步骤均进入调用方共享预算，精确上限通过少一拒绝', () => {
  const hex = '0a080001730006eda0bdedb880070001620000000301ff800900016c030000000200000001ffffffff00';
  for (const materialize of [false, true]) {
    const options = { materialize };
    const baseline = read(hex, options);
    assert.equal(baseline.snapshot.nodes, 9);
    assert.deepEqual(read(hex, options, { maxSteps: baseline.snapshot.steps, maxNodes: 9 }).value, baseline.value);
    assert.throws(() => read(hex, options, { maxSteps: baseline.snapshot.steps - 1 }), { code: 'stepLimit' });
    assert.throws(() => read(hex, options, { maxNodes: 8 }), { code: 'nodeLimit' });
    const cursor = createWireCursor(Buffer.from('010401050106', 'hex'), { maxNodes: 2 });
    assert.deepEqual(readWireNbt(cursor, options), materialize ? tag('byte', 4) : undefined);
    assert.deepEqual(readWireNbt(cursor, options), materialize ? tag('byte', 5) : undefined);
    assert.throws(() => readWireNbt(cursor, options), { code: 'nodeLimit' });
    assert.equal(cursor.position, 5);
    const textSteps = read('08000141', options).snapshot.steps;
    const texts = createWireCursor(Buffer.from('0800014108000142', 'hex'), { maxSteps: textSteps * 2 - 1 });
    readWireNbt(texts, options);
    assert.throws(() => readWireNbt(texts, options), { code: 'stepLimit' });
  }
});

test('NBT物化只消费当前根，后续包字段保留原始字节', () => {
  for (const sample of roots) {
    const bytes = Buffer.concat([Buffer.from(sample.hex, 'hex'), Buffer.from([0xa5, 0x5a])]);
    const saved = Buffer.from(bytes);
    const cursor = createWireCursor(bytes);
    assert.deepEqual(readWireNbt(cursor, { materialize: true }), sample.value);
    assert.equal(cursor.remaining, 2);
    assert.equal(cursor.readUInt8(), 0xa5);
    assert.equal(cursor.readUInt8(), 0x5a);
    cursor.expectEnd();
    assert.deepEqual(bytes, saved);
  }
});

test('读结果与输入及后续读取结果隔离，嵌套数组和Compound不共享引用', () => {
  const hex = '0a0900016c0a00000001070001620000000201ff0400017100200000000000010000';
  const expected = tag('compound', {
    l: tag('list', { type: 'compound', value: [{ b: tag('byteArray', [1, -1]), q: tag('long', 9007199254740993n) }] }),
  });
  const bytes = Buffer.from(hex, 'hex');
  const saved = Buffer.from(bytes);
  const first = /** @type {any} */ (read(bytes).value);
  const second = read(bytes).value;
  assert.deepEqual(first, expected);
  const firstMembers = /** @type {any} */ (first.value).l.value.value;
  firstMembers[0].b.value[0] = 42;
  firstMembers[0].q.value = 0n;
  firstMembers.push({});
  assert.deepEqual(bytes, saved);
  assert.deepEqual(second, expected);
  const detached = read(bytes).value;
  bytes.fill(0);
  assert.deepEqual(detached, expected);
});