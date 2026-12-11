import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireCursor, wireCursorLimits, WireReadError } from '../src/adapters/minecraft/wireCursor.js';

/** @param {()=>unknown} run @param {string} code */
function rejected(run, code) { assert.throws(run, error => error instanceof WireReadError && error.code === code); }

test('读取器只接受 Buffer 和固定包体上限，空体可验证完整消费', () => {
  assert.deepEqual(wireCursorLimits, { maxBodyBytes: 2097151, maxSteps: 1048576, maxNodes: 262144 });
  assert.ok(Object.isFrozen(wireCursorLimits));
  for (const body of [null, '0', new Uint8Array([0]), Buffer.alloc(wireCursorLimits.maxBodyBytes + 1)]) {
    rejected(() => createWireCursor(/** @type {any} */(body)), 'invalidBody');
  }
  const empty = createWireCursor(Buffer.alloc(0));
  assert.equal(empty.position, 0); assert.equal(empty.remaining, 0); empty.expectEnd();
  const maximum = createWireCursor(Buffer.alloc(wireCursorLimits.maxBodyBytes));
  assert.equal(maximum.readBytes(wireCursorLimits.maxBodyBytes).length, wireCursorLimits.maxBodyBytes); maximum.expectEnd();
  assert.ok(Object.isFrozen(maximum));
});

test('读取预算可收窄到零但不能放宽或接受非安全整数', () => {
  for (const key of ['maxSteps', 'maxNodes']) {
    const limit = key === 'maxSteps' ? wireCursorLimits.maxSteps : wireCursorLimits.maxNodes;
    for (const value of [-1, 0.5, NaN, Infinity, null, limit + 1, Number.MAX_SAFE_INTEGER]) {
      rejected(() => createWireCursor(Buffer.alloc(0), /** @type {any} */({ [key]: value })), 'invalidLimit');
    }
    createWireCursor(Buffer.alloc(0), { [key]: limit });
    createWireCursor(Buffer.alloc(0), { [key]: 0 });
  }
  for (const options of [null, [], 1]) rejected(() => createWireCursor(Buffer.alloc(0), /** @type {any} */(options)), 'invalidLimit');
});

test('定宽字段按大端读取有符号边界、64位精度及负零', () => {
  const body = Buffer.alloc(30);
  body.writeUInt8(255, 0); body.writeInt8(-128, 1);
  body.writeUInt16BE(65535, 2); body.writeInt16BE(-32768, 4);
  body.writeInt32BE(-2147483648, 6); body.writeBigInt64BE(-(1n << 63n), 10);
  body.writeFloatBE(-0, 18); body.writeDoubleBE(-Math.PI, 22);
  const cursor = createWireCursor(body);
  assert.equal(cursor.readUInt8(), 255); assert.equal(cursor.readInt8(), -128);
  assert.equal(cursor.readUInt16(), 65535); assert.equal(cursor.readInt16(), -32768);
  assert.equal(cursor.readInt32(), -2147483648); assert.equal(cursor.readBigInt64(), -(1n << 63n));
  assert.ok(Object.is(cursor.readFloat32(), -0)); assert.equal(cursor.readFloat64(), -Math.PI);
  assert.equal(cursor.position, 30); assert.equal(cursor.remaining, 0); cursor.expectEnd();
});

test('所有定宽读取在越界前拒绝，位置不前移', () => {
  const readers = /** @type {[keyof ReturnType<typeof createWireCursor>,number][]} */([
    ['readUInt8', 1], ['readInt8', 1], ['readUInt16', 2], ['readInt16', 2],
    ['readInt32', 4], ['readBigInt64', 8], ['readFloat32', 4], ['readFloat64', 8], ['peekUInt8', 1],
  ]);
  for (const [name, width] of readers) {
    const cursor = createWireCursor(Buffer.alloc(width - 1));
    rejected(() => /** @type {()=>unknown} */(cursor[name])(), 'truncated');
    assert.equal(cursor.position, 0); assert.equal(cursor.remaining, width - 1);
  }
});

test('浮点特殊值保持 Number 语义，不强制有限或规范化位模式', () => {
  for (const [hex, method] of /** @type {[string,'readFloat32'|'readFloat64'][]} */([
    ['7fa12345', 'readFloat32'], ['7ff0000000000001', 'readFloat64'],
  ])) assert.ok(Number.isNaN(createWireCursor(Buffer.from(hex, 'hex'))[method]()));
  assert.equal(createWireCursor(Buffer.from('7f800000', 'hex')).readFloat32(), Infinity);
  assert.equal(createWireCursor(Buffer.from('fff0000000000000', 'hex')).readFloat64(), -Infinity);
});

test('peek 不前移，readBytes 返回原 Buffer 视图，skip 与零长度消费不改写数据', () => {
  const body = Buffer.from([10, 20, 30, 40]); const before = Buffer.from(body);
  const cursor = createWireCursor(body);
  assert.equal(cursor.peekUInt8(), 10); assert.equal(cursor.position, 0);
  cursor.skip(1); const bytes = cursor.readBytes(2);
  assert.deepEqual(bytes, Buffer.from([20, 30])); assert.strictEqual(bytes.buffer, body.buffer);
  assert.equal(bytes.byteOffset, body.byteOffset + 1);
  assert.equal(cursor.remaining, 1); cursor.skip(1);
  assert.equal(cursor.readBytes(0).length, 0); cursor.skip(0); cursor.expectEnd();
  assert.deepEqual(body, before);
});

test('长度拒绝负数、小数和不安全加法，失败不改变位置', () => {
  for (const length of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, /** @type {any} */('1')]) {
    const cursor = createWireCursor(Buffer.from([1]));
    rejected(() => cursor.readBytes(length), 'invalidLength');
    rejected(() => cursor.skip(length), 'invalidLength');
    assert.equal(cursor.position, 0);
  }
  const cursor = createWireCursor(Buffer.from([1]));
  rejected(() => cursor.skip(Number.MAX_SAFE_INTEGER), 'truncated');
  rejected(() => cursor.readBytes(2), 'truncated'); assert.equal(cursor.position, 0);
});

test('VarInt 保留 signed32 边界与非最短编码，负值读取与计数验证分离', () => {
  const vectors = /** @type {[number[],number][]} */([
    [[0], 0], [[128, 0], 0], [[128, 128, 128, 128, 0], 0], [[127], 127], [[128, 1], 128],
    [[255, 127], 16383], [[255, 255, 255, 255, 7], 2147483647],
    [[128, 128, 128, 128, 8], -2147483648], [[255, 255, 255, 255, 15], -1],
  ]);
  for (const [bytes, expected] of vectors) {
    const body = Buffer.from(bytes); const before = Buffer.from(body); const cursor = createWireCursor(body);
    const value = cursor.readVarInt(); assert.equal(value, expected);
    assert.equal(cursor.position, bytes.length); cursor.expectEnd(); assert.deepEqual(body, before);
    if (expected < 0) rejected(() => cursor.count(value), 'invalidCount');
  }
});

test('VarLong 保留 signed64、超过 Number 精度的整数与非最短编码', () => {
  const vectors = /** @type {[number[],bigint][]} */([
    [[0], 0n], [[128, 0], 0n], [[128, 128, 128, 128, 128, 128, 128, 128, 128, 0], 0n],
    [[129, 128, 128, 128, 128, 128, 128, 16], 9007199254740993n],
    [[255, 255, 255, 255, 255, 255, 255, 239, 255, 1], -9007199254740993n],
    [[255, 255, 255, 255, 255, 255, 255, 255, 127], (1n << 63n) - 1n],
    [[128, 128, 128, 128, 128, 128, 128, 128, 128, 1], -(1n << 63n)],
    [[255, 255, 255, 255, 255, 255, 255, 255, 255, 1], -1n],
  ]);
  for (const [bytes, expected] of vectors) {
    const cursor = createWireCursor(Buffer.from(bytes)); assert.equal(cursor.readVarLong(), expected);
    assert.equal(cursor.position, bytes.length); cursor.expectEnd();
  }
});

test('VarInt 截断、第五字节溢出与六字节输入在自身读取器中拒绝', () => {
  for (let length = 0; length < 5; length += 1) {
    const cursor = createWireCursor(Buffer.alloc(length, 128));
    rejected(() => cursor.readVarInt(), 'truncated'); assert.equal(cursor.position, length);
  }
  for (const bytes of [[128, 128, 128, 128, 16], [255, 255, 255, 255, 31], [128, 128, 128, 128, 128], [128, 128, 128, 128, 128, 0]]) {
    const cursor = createWireCursor(Buffer.from(bytes));
    rejected(() => cursor.readVarInt(), 'invalidVarInt'); assert.equal(cursor.position, 5);
  }
});

test('VarLong 截断、第十字节溢出与十一字节输入在自身读取器中拒绝', () => {
  for (let length = 0; length < 10; length += 1) {
    const cursor = createWireCursor(Buffer.alloc(length, 128));
    rejected(() => cursor.readVarLong(), 'truncated'); assert.equal(cursor.position, length);
  }
  for (const last of [2, 128, 255]) {
    const cursor = createWireCursor(Buffer.from([...Array(9).fill(128), last, 0]));
    rejected(() => cursor.readVarLong(), 'invalidVarLong'); assert.equal(cursor.position, 10);
  }
});

test('步骤预算累计且不放宽，失败发生在下一次位置推进之前', () => {
  const peek = createWireCursor(Buffer.from([1]), { maxSteps: 1 });
  assert.equal(peek.peekUInt8(), 1); rejected(() => peek.readUInt8(), 'stepLimit'); assert.equal(peek.position, 0);
  const variable = createWireCursor(Buffer.from([128, 0]), { maxSteps: 1 });
  rejected(() => variable.readVarInt(), 'stepLimit'); assert.equal(variable.position, 1);
  const explicit = createWireCursor(Buffer.alloc(0), { maxSteps: 3 });
  explicit.step(2); explicit.step(0); explicit.step(); rejected(() => explicit.step(), 'stepLimit');
  for (const amount of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) rejected(() => explicit.step(amount), 'invalidBudget');
  rejected(() => explicit.step(Number.MAX_SAFE_INTEGER), 'stepLimit');
  const zero = createWireCursor(Buffer.alloc(0), { maxSteps: 0 });
  zero.step(0); rejected(() => zero.expectEnd(), 'stepLimit');
});

test('count 只验证单次计数，累计节点由 node 独立管理', () => {
  const cursor = createWireCursor(Buffer.alloc(0), { maxNodes: 5 });
  assert.equal(cursor.count(5), 5); assert.equal(cursor.count(5), 5);
  cursor.node(5); cursor.node(0); assert.equal(cursor.count(5), 5);
  rejected(() => cursor.node(), 'nodeLimit');
  for (const value of [-1, 0.5, 6, NaN, Infinity, Number.MAX_SAFE_INTEGER, 1n, '1']) rejected(() => cursor.count(value), 'invalidCount');
  for (const amount of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) rejected(() => cursor.node(amount), 'invalidBudget');
  rejected(() => cursor.node(Number.MAX_SAFE_INTEGER), 'nodeLimit');
  const zero = createWireCursor(Buffer.alloc(0), { maxNodes: 0 });
  assert.equal(zero.count(0), 0); zero.node(0);
  rejected(() => zero.count(1), 'invalidCount'); rejected(() => zero.node(), 'nodeLimit');
});

test('expectEnd 只在包体完整消费后成功，错误保留分类与 cause', () => {
  const cursor = createWireCursor(Buffer.from([1, 2])); cursor.readUInt8();
  rejected(() => cursor.expectEnd(), 'trailingBytes'); assert.equal(cursor.position, 1);
  cursor.readUInt8(); cursor.expectEnd();
  const cause = new Error('字段夹具。'); const error = new WireReadError('fixture', '字段读取失败。', cause);
  assert.equal(error.name, 'WireReadError'); assert.equal(error.code, 'fixture'); assert.strictEqual(error.cause, cause);
});

test('inspect 返回只读位置和真实预算快照，不包含包体', () => {
  const cursor = createWireCursor(Buffer.from([1, 2]), { maxSteps: 3, maxNodes: 2 });
  const before = cursor.inspect();
  assert.deepEqual(before, { position: 0, remaining: 2, steps: 0, nodes: 0 }); assert.ok(Object.isFrozen(before));
  cursor.count(2); cursor.node(2); cursor.readUInt8(); cursor.peekUInt8();
  assert.deepEqual(cursor.inspect(), { position: 1, remaining: 1, steps: 3, nodes: 2 });
  rejected(() => cursor.readUInt8(), 'stepLimit');
  assert.deepEqual(cursor.inspect(), { position: 1, remaining: 1, steps: 3, nodes: 2 });
  assert.deepEqual(before, { position: 0, remaining: 2, steps: 0, nodes: 0 });
});
