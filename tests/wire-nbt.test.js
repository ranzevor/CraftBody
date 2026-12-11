import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireCursor, WireReadError, wireCursorLimits } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';

/** @param {number} value */
function i32(value) { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); return bytes; }
/** @param {Buffer} value */
function text(value) { const size = Buffer.alloc(2); size.writeUInt16BE(value.length); return Buffer.concat([size, value]); }
/** @param {number} type @param {Buffer} payload */
function tag(type, payload) { return Buffer.concat([Buffer.from([type]), payload]); }
/** @param {number} type @param {Buffer} payload @param {Buffer} [name] */
function named(type, payload, name = Buffer.alloc(0)) { return Buffer.concat([Buffer.from([type]), text(name), payload]); }
/** @param {number} elementType @param {number} count @param {Buffer} [payload] */
function list(elementType, count, payload = Buffer.alloc(0)) { return Buffer.concat([Buffer.from([elementType]), i32(count), payload]); }

const samples = [
  { type: 1, payload: Buffer.from([42]) },
  { type: 2, payload: Buffer.from([0, 42]) },
  { type: 3, payload: i32(42) },
  { type: 4, payload: Buffer.alloc(8, 42) },
  { type: 5, payload: Buffer.alloc(4, 42) },
  { type: 6, payload: Buffer.alloc(8, 42) },
  { type: 7, payload: Buffer.concat([i32(3), Buffer.from([1, 2, 3])]) },
  { type: 8, payload: text(Buffer.from('你好')) },
  { type: 9, payload: list(3, 2, Buffer.concat([i32(1), i32(2)])) },
  { type: 10, payload: Buffer.concat([named(1, Buffer.from([7]), Buffer.from('字段')), Buffer.from([0])]) },
  { type: 11, payload: Buffer.concat([i32(2), i32(3), i32(4)]) },
  { type: 12, payload: Buffer.concat([i32(2), Buffer.alloc(16, 42)]) },
];

/** @param {Buffer} wire @param {Parameters<typeof createWireCursor>[1]} [options] */
function complete(wire, options = {}) {
  const body = Buffer.concat([wire, Buffer.from([0xa5, 0x5a])]);
  const original = Buffer.from(body);
  const cursor = createWireCursor(body, options);
  assert.equal(readWireNbt(cursor), undefined);
  assert.equal(cursor.position, wire.length);
  assert.equal(cursor.remaining, 2);
  assert.equal(cursor.readUInt8(), 0xa5);
  assert.deepEqual(body, original);
  return cursor;
}

/** @param {number} depth @param {Buffer} [leaf] */
function compoundChain(depth, leaf = tag(1, Buffer.from([7]))) {
  const payload = [Buffer.from([10])];
  for (let index = 1; index < depth; index++) payload.push(named(10, Buffer.alloc(0)));
  payload.push(named(leaf[0], leaf.subarray(1)));
  payload.push(Buffer.alloc(depth));
  return Buffer.concat(payload);
}

test('匿名 NBT 的 12 种载荷精确消费，输入保持不变且后续字段可读', () => {
  for (const sample of samples) complete(tag(sample.type, sample.payload));
});

test('根 00 只消费标志，optional 缺失与普通根领域判断保持分离', () => {
  for (const optional of [false, true]) {
    const cursor = createWireCursor(Buffer.from([0, 42]), { maxNodes: 0 });
    assert.equal(readWireNbt(cursor, { optional }), undefined);
    assert.equal(cursor.position, 1);
    assert.equal(cursor.readUInt8(), 42);
    assert.equal(cursor.inspect().nodes, 0);
  }
});

test('Compound 的 u16 名称、重复名称和 00 结束按线序消费', () => {
  const key = Buffer.from('相同');
  const body = tag(10, Buffer.concat([
    named(1, Buffer.from([7]), key),
    named(2, Buffer.from([0, 8]), key),
    named(8, text(Buffer.alloc(0))),
    Buffer.from([0]),
  ]));
  const cursor = complete(body);
  assert.equal(cursor.inspect().nodes, 4);
  complete(Buffer.from([10, 0]));
});

test('List 的六种固定元素及六种可变元素均按声明个数消费', () => {
  for (const sample of samples) {
    const payload = Buffer.concat([sample.payload, sample.payload]);
    complete(tag(9, list(sample.type, 2, payload)));
  }
});

test('空 List 保留任意 elementType，不误拒绝未定义类型', () => {
  for (const type of [0, 1, 6, 9, 10, 12, 13, 127, 128, 255]) {
    const cursor = complete(tag(9, list(type, 0)));
    assert.equal(cursor.inspect().nodes, 1);
  }
});

test('非空 List 拒绝结束类型和未定义元素类型', () => {
  assert.throws(() => readWireNbt(createWireCursor(tag(9, list(0, 1)))), { code: 'invalidNbtList' });
  for (const type of [13, 127, 255]) {
    assert.throws(() => readWireNbt(createWireCursor(tag(9, list(type, 1)))), { code: 'invalidNbtTag' });
  }
});

test('官方树读取入口拒绝负 NBT List 计数，不套用宽松 skip 表征', () => {
  for (const count of [-1, -2147483648]) {
    for (const type of [0, 1, 9, 255]) {
      const cursor = createWireCursor(tag(9, list(type, count)));
      assert.throws(() => readWireNbt(cursor), { code: 'invalidCount' });
      assert.equal(cursor.position, 6);
    }
  }
});

test('普通 VarInt 计数与 NBT signed i32 List 计数分别读取后拒绝负值', () => {
  const plain = createWireCursor(Buffer.from([255, 255, 255, 255, 15]));
  const plainCount = plain.readVarInt();
  assert.equal(plainCount, -1);
  assert.throws(() => plain.count(plainCount), { code: 'invalidCount' });
  assert.equal(plain.position, 5);
  const nbt = createWireCursor(tag(9, list(1, -1)));
  assert.throws(() => readWireNbt(nbt), { code: 'invalidCount' });
  assert.equal(nbt.position, 6);
});

test('数组拒绝负长度，整数/长数组和 List 的元素计数不能越过预算', () => {
  for (const type of [7, 11, 12]) {
    assert.throws(() => readWireNbt(createWireCursor(tag(type, i32(-1)))), { code: 'invalidCount' });
  }
  for (const type of [11, 12]) {
    assert.throws(() => readWireNbt(createWireCursor(tag(type, i32(wireCursorLimits.maxNodes + 1)))), { code: 'invalidCount' });
  }
  assert.throws(() => readWireNbt(createWireCursor(tag(9, list(1, wireCursorLimits.maxNodes + 1)))), { code: 'invalidCount' });
});

test('ByteArray 按候选数字 Array 预占节点，合法大字节块以对象预算拒绝', () => {
  const acceptedLength = wireCursorLimits.maxNodes - 1;
  const accepted = createWireCursor(tag(7, Buffer.concat([i32(acceptedLength), Buffer.alloc(acceptedLength, 42)])));
  assert.equal(readWireNbt(accepted), undefined);
  assert.equal(accepted.remaining, 0);
  assert.equal(accepted.inspect().nodes, wireCursorLimits.maxNodes);
  const length = wireCursorLimits.maxBodyBytes - 5;
  const cursor = createWireCursor(tag(7, Buffer.concat([i32(length), Buffer.alloc(length, 42)])));
  assert.throws(() => readWireNbt(cursor), { code: 'nodeLimit' });
  assert.equal(cursor.position, 5);
  assert.equal(cursor.remaining, length);
});

test('固定元素乘法先核对剩余载荷，不推进残缺数组或 List 的元素区', () => {
  for (const type of [11, 12]) {
    const width = type === 11 ? 4 : 8;
    const cursor = createWireCursor(tag(type, Buffer.concat([i32(3), Buffer.alloc(3 * width - 1)])));
    assert.throws(() => readWireNbt(cursor), { code: 'truncated' });
    assert.equal(cursor.position, 5);
  }
  for (const [type, width] of [[1, 1], [2, 2], [3, 4], [4, 8], [5, 4], [6, 8]]) {
    const cursor = createWireCursor(tag(9, list(type, 3, Buffer.alloc(3 * width - 1))));
    assert.throws(() => readWireNbt(cursor), { code: 'truncated' });
    assert.equal(cursor.position, 6);
  }
});

test('每种合法载荷的所有截断前缀都产生 WireReadError', () => {
  for (const sample of samples) {
    const body = tag(sample.type, sample.payload);
    for (let length = 0; length < body.length; length++) {
      assert.throws(() => readWireNbt(createWireCursor(body.subarray(0, length))), error => error instanceof WireReadError && error.code === 'truncated');
    }
  }
});

test('u16 字符串及 Compound 名称允许 65535 字节，短尾拒绝', () => {
  const bytes = Buffer.alloc(65535, 65);
  complete(tag(8, text(bytes)));
  complete(tag(10, Buffer.concat([named(1, Buffer.from([1]), bytes), Buffer.from([0])])));
  const body = tag(8, text(bytes));
  assert.throws(() => readWireNbt(createWireCursor(body.subarray(0, -1))), { code: 'truncated' });
});

test('容器深度超过 64 仍合法，512 层通过而 513 层拒绝', () => {
  complete(compoundChain(65));
  complete(compoundChain(512));
  assert.throws(() => readWireNbt(createWireCursor(compoundChain(513))), { code: 'nbtDepthLimit' });
});

test('深度只计算 List/Compound，空列表同样在入口计入', () => {
  complete(compoundChain(511, tag(9, list(255, 0))));
  assert.throws(() => readWireNbt(createWireCursor(compoundChain(512, tag(9, list(255, 0))))), { code: 'nbtDepthLimit' });
  const payload = [Buffer.from([9])];
  for (let depth = 1; depth < 512; depth++) payload.push(list(9, 1));
  payload.push(list(1, 1, Buffer.from([7])));
  const atLimit = Buffer.concat(payload);
  complete(atLimit);
  const overLimit = tag(9, list(9, 1, atLimit.subarray(1)));
  assert.throws(() => readWireNbt(createWireCursor(overLimit)), { code: 'nbtDepthLimit' });
});

test('节点预算累计列表与整数数组元素，步骤预算在载荷推进前拒绝', () => {
  const wire = tag(9, list(3, 2, Buffer.concat([i32(1), i32(2)])));
  const accepted = complete(wire, { maxNodes: 3 });
  assert.equal(accepted.inspect().nodes, 3);
  const rejected = createWireCursor(wire, { maxNodes: 2 });
  assert.throws(() => readWireNbt(rejected), { code: 'nodeLimit' });
  assert.equal(rejected.position, 6);
  const array = createWireCursor(tag(11, Buffer.concat([i32(2), i32(1), i32(2)])), { maxNodes: 2 });
  assert.throws(() => readWireNbt(array), { code: 'nodeLimit' });
  assert.equal(array.position, 5);
  const steps = createWireCursor(Buffer.from([1, 42]), { maxSteps: 2 });
  assert.throws(() => readWireNbt(steps), { code: 'stepLimit' });
  assert.equal(steps.position, 1);
});

test('多个匿名根共享累计节点预算，未知根和 Compound tag 拒绝', () => {
  const cursor = createWireCursor(Buffer.from([1, 4, 1, 5, 1, 6]), { maxNodes: 2 });
  readWireNbt(cursor);
  readWireNbt(cursor);
  assert.throws(() => readWireNbt(cursor), { code: 'nodeLimit' });
  assert.equal(cursor.position, 5);
  for (const type of [13, 127, 255]) {
    assert.throws(() => readWireNbt(createWireCursor(Buffer.from([type]))), { code: 'invalidNbtTag' });
    assert.throws(() => readWireNbt(createWireCursor(Buffer.from([10, type]))), { code: 'invalidNbtTag' });
  }
});
