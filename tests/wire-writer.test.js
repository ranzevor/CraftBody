import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireWriter, wireWriterLimits, WireWriteError } from '../src/adapters/minecraft/wireWriter.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';

/** @param {()=>unknown} run @param {string} code */
function rejected(run, code) { assert.throws(run, error => error instanceof WireWriteError && error.code === code); }

test('固定写入上限只可收窄，空输出与预算快照保持独立', () => {
  assert.deepEqual(wireWriterLimits, { maxBodyBytes: 2097151, maxSteps: 1048576, maxNodes: 262144 });
  assert.ok(Object.isFrozen(wireWriterLimits));
  for (const key of ['maxSteps', 'maxNodes']) {
    const limit = key === 'maxSteps' ? wireWriterLimits.maxSteps : wireWriterLimits.maxNodes;
    for (const value of [-1, 0.5, NaN, Infinity, null, limit + 1, Number.MAX_SAFE_INTEGER]) {
      rejected(() => createWireWriter(/** @type {any} */({ [key]: value })), 'invalidLimit');
    }
    createWireWriter({ [key]: 0 }); createWireWriter({ [key]: limit });
  }
  for (const options of [null, [], 1]) rejected(() => createWireWriter(/** @type {any} */(options)), 'invalidLimit');
  const writer = createWireWriter(); const before = writer.inspect();
  assert.deepEqual(before, { position: 0, remaining: 2097151, steps: 0, nodes: 0 });
  assert.equal(writer.remaining, wireWriterLimits.maxBodyBytes);
  assert.ok(Object.isFrozen(before)); assert.ok(Object.isFrozen(writer));
  assert.deepEqual(writer.finish(), Buffer.alloc(0));
  assert.deepEqual(before, { position: 0, remaining: 2097151, steps: 0, nodes: 0 });
  assert.equal(writer.inspect().steps, 1);
});

test('大端整数边界精确写入，错误类型或范围不改变既有输出', () => {
  const vectors = /** @type {[keyof ReturnType<typeof createWireWriter>,number,number,string,string][]} */([
    ['writeUInt8', 0, 255, '00', 'ff'], ['writeInt8', -128, 127, '80', '7f'],
    ['writeUInt16', 0, 65535, '0000', 'ffff'], ['writeInt16', -32768, 32767, '8000', '7fff'],
    ['writeInt32', -2147483648, 2147483647, '80000000', '7fffffff'],
  ]);
  for (const [method, minimum, maximum, lowHex, highHex] of vectors) {
    const writer = createWireWriter(); const write = /** @type {(value:unknown)=>void} */(writer[method]);
    write(minimum); write(maximum);
    assert.equal(writer.finish().toString('hex'), lowHex + highHex);
    const before = writer.inspect();
    for (const value of [minimum - 1, maximum + 1, 0.5, NaN, Infinity, 1n, '1', null]) rejected(() => write(value), 'invalidInteger');
    assert.deepEqual(writer.inspect(), before);
    assert.equal(writer.finish().toString('hex'), lowHex + highHex);
  }
});

test('fixed i64 只接受 signed64 BigInt 并完整保留边界和 Number 外精度', () => {
  const values = [-(1n << 63n), (1n << 63n) - 1n, 9007199254740993n, -9007199254740993n];
  const writer = createWireWriter(); for (const value of values) writer.writeBigInt64(value);
  const body = writer.finish(); const cursor = createWireCursor(body);
  for (const value of values) assert.equal(cursor.readBigInt64(), value); cursor.expectEnd();
  assert.equal(body.subarray(0, 16).toString('hex'), '80000000000000007fffffffffffffff');
  const before = writer.inspect();
  for (const value of [-(1n << 63n) - 1n, 1n << 63n, 1, NaN, Infinity, '1', null]) rejected(() => writer.writeBigInt64(value), 'invalidI64');
  assert.deepEqual(writer.inspect(), before);
});

test('VarInt 写出规范 signed32 表示且拒绝越界请求', () => {
  const vectors = /** @type {[number,string][]} */([
    [0, '00'], [127, '7f'], [128, '8001'], [16383, 'ff7f'],
    [2147483647, 'ffffffff07'], [-2147483648, '8080808008'], [-1, 'ffffffff0f'],
  ]);
  for (const [value, hex] of vectors) {
    const writer = createWireWriter(); writer.writeVarInt(value);
    const body = writer.finish(); assert.equal(body.toString('hex'), hex);
    assert.equal(createWireCursor(body).readVarInt(), value);
  }
  const writer = createWireWriter(); writer.writeVarInt(3); const before = writer.inspect();
  for (const value of [-2147483649, 2147483648, 0.5, NaN, Infinity, 1n, '1']) rejected(() => writer.writeVarInt(value), 'invalidInteger');
  assert.deepEqual(writer.inspect(), before); assert.deepEqual(writer.finish(), Buffer.from([3]));
});

test('VarLong 写出规范 signed64 表示而不经 Number 转换', () => {
  const vectors = /** @type {[bigint,string][]} */([
    [0n, '00'], [127n, '7f'], [128n, '8001'],
    [9007199254740993n, '8180808080808010'], [-9007199254740993n, 'ffffffffffffffefff01'],
    [(1n << 63n) - 1n, 'ffffffffffffffff7f'], [-(1n << 63n), '80808080808080808001'], [-1n, 'ffffffffffffffffff01'],
  ]);
  for (const [value, hex] of vectors) {
    const writer = createWireWriter(); writer.writeVarLong(value);
    const body = writer.finish(); assert.equal(body.toString('hex'), hex);
    assert.equal(createWireCursor(body).readVarLong(), value);
  }
  const writer = createWireWriter(); writer.writeVarLong(3n); const before = writer.inspect();
  for (const value of [-(1n << 63n) - 1n, 1n << 63n, 1, NaN, Infinity, '1']) rejected(() => writer.writeVarLong(value), 'invalidI64');
  assert.deepEqual(writer.inspect(), before); assert.deepEqual(writer.finish(), Buffer.from([3]));
});

test('浮点允许NaN、无穷和负零，f32有限溢出在写入前拒绝', () => {
  const values = [NaN, Infinity, -Infinity, -0, 0.1, 3.4028234663852886e38];
  const single = createWireWriter(); const double = createWireWriter();
  for (const value of values) { single.writeFloat32(value); double.writeFloat64(value); }
  const singleCursor = createWireCursor(single.finish()); const doubleCursor = createWireCursor(double.finish());
  for (const value of values) {
    const f32 = singleCursor.readFloat32(); const f64 = doubleCursor.readFloat64();
    if (Number.isNaN(value)) { assert.ok(Number.isNaN(f32)); assert.ok(Number.isNaN(f64)); }
    else { assert.ok(Object.is(f32, Math.fround(value))); assert.ok(Object.is(f64, value)); }
  }
  singleCursor.expectEnd(); doubleCursor.expectEnd();
  const before = single.inspect();
  for (const value of [Number.MAX_VALUE, -Number.MAX_VALUE, '1', 1n, null]) rejected(() => single.writeFloat32(value), 'invalidFloat');
  assert.deepEqual(single.inspect(), before);
  for (const value of ['1', 1n, null]) rejected(() => double.writeFloat64(value), 'invalidFloat');
});

test('布尔仅由 boolean 生成00/01，数值不会自动强制转换', () => {
  const writer = createWireWriter(); writer.writeBoolean(false); writer.writeBoolean(true);
  assert.deepEqual(writer.finish(), Buffer.from([0, 1])); const before = writer.inspect();
  for (const value of [0, 1, 2, 'true', null, undefined]) rejected(() => writer.writeBoolean(value), 'invalidBoolean');
  assert.deepEqual(writer.inspect(), before);
});

test('字节输入立即复制，扩容保留前缀，finish快照不共享内部缓冲', () => {
  const writer = createWireWriter(); writer.writeUInt8(7);
  const payload = Buffer.alloc(1025, 41); writer.writeBytes(payload); payload.fill(99);
  const tail = Buffer.alloc(2049, 73); writer.writeBytes(tail);
  const first = writer.finish();
  assert.equal(first.length, 3075); assert.equal(first[0], 7);
  assert.ok(first.subarray(1, 1026).equals(Buffer.alloc(1025, 41)));
  assert.ok(first.subarray(1026).equals(tail));
  first.fill(0); const second = writer.finish(); assert.equal(second[0], 7); assert.equal(second[1], 41);
  writer.writeUInt8(9); assert.equal(second.length, 3075); assert.equal(writer.finish().at(-1), 9);
  const before = writer.inspect();
  for (const value of [new Uint8Array([1]), new Proxy(Buffer.from([1]), {}), [], 'x', null]) rejected(() => writer.writeBytes(value), 'invalidBytes');
  assert.deepEqual(writer.inspect(), before);
});

test('包体最大容量完整写入，超出容量失败不会追加或消耗预算', () => {
  const writer = createWireWriter(); const payload = Buffer.alloc(wireWriterLimits.maxBodyBytes, 17);
  writer.writeBytes(payload); const before = writer.inspect();
  assert.equal(before.position, wireWriterLimits.maxBodyBytes); assert.equal(before.remaining, 0);
  assert.equal(writer.remaining, 0);
  rejected(() => writer.writeUInt8(1), 'bodyLimit');
  rejected(() => writer.writeVarLong(-1n), 'bodyLimit');
  rejected(() => writer.writeBytes(Buffer.from([1])), 'bodyLimit');
  assert.deepEqual(writer.inspect(), before); assert.ok(writer.finish().equals(payload));
  const oversized = createWireWriter();
  rejected(() => oversized.writeBytes(Buffer.alloc(wireWriterLimits.maxBodyBytes + 1)), 'bodyLimit');
  assert.equal(oversized.position, 0); assert.equal(oversized.inspect().steps, 0);
});

test('字节写入不会执行输入 Buffer 可覆写的复制方法', () => {
  const payload = Buffer.from([3, 4]); let calls = 0;
  Object.defineProperty(payload, 'copy', { value() { calls += 1; throw new Error('不应调用输入方法。'); } });
  Object.defineProperty(payload, 'length', { get() { calls += 1; throw new Error('不应读取覆写长度。'); } });
  const writer = createWireWriter(); writer.writeUInt8(1); writer.writeBytes(payload);
  assert.equal(calls, 0); assert.deepEqual(writer.finish(), Buffer.from([1, 3, 4]));
});

test('步骤预算不足时定宽与可变整数都保持完整字段的原子写入', () => {
  const writer = createWireWriter({ maxSteps: 3 }); writer.writeUInt8(9);
  const before = writer.inspect(); rejected(() => writer.writeVarInt(-1), 'stepLimit');
  rejected(() => writer.writeVarLong(-1n), 'stepLimit'); assert.deepEqual(writer.inspect(), before);
  writer.writeUInt8(8); assert.deepEqual(writer.finish(), Buffer.from([9, 8]));
  rejected(() => writer.writeInt32(1), 'stepLimit'); assert.equal(writer.position, 2);
  rejected(() => writer.finish(), 'stepLimit');
  const zero = createWireWriter({ maxSteps: 0 }); zero.step(0);
  rejected(() => zero.writeBytes(Buffer.alloc(0)), 'stepLimit'); rejected(() => zero.finish(), 'stepLimit');
  assert.deepEqual(zero.inspect(), { position: 0, remaining: 2097151, steps: 0, nodes: 0 });
  const variable = createWireWriter({ maxSteps: 10 }); variable.writeVarLong(-1n);
  assert.equal(variable.position, 10); assert.equal(variable.inspect().steps, 10);
});

test('count不累加节点，累计node与step拒绝不安全增量', () => {
  const writer = createWireWriter({ maxNodes: 5, maxSteps: 8 });
  assert.equal(writer.count(5), 5); assert.equal(writer.count(5), 5); writer.node(5); writer.node(0);
  assert.equal(writer.count(5), 5); assert.equal(writer.inspect().nodes, 5); assert.equal(writer.inspect().steps, 3);
  rejected(() => writer.node(), 'nodeLimit');
  for (const value of [-1, 0.5, 6, NaN, Infinity, Number.MAX_SAFE_INTEGER, 1n, '1']) rejected(() => writer.count(value), 'invalidCount');
  for (const amount of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    rejected(() => writer.node(amount), 'invalidBudget'); rejected(() => writer.step(amount), 'invalidBudget');
  }
  rejected(() => writer.node(Number.MAX_SAFE_INTEGER), 'nodeLimit'); rejected(() => writer.step(Number.MAX_SAFE_INTEGER), 'stepLimit');
  writer.step(5); assert.equal(writer.inspect().steps, 8); rejected(() => writer.step(), 'stepLimit');
  const zero = createWireWriter({ maxNodes: 0 }); zero.count(0); zero.node(0);
  rejected(() => zero.node(), 'nodeLimit'); rejected(() => zero.count(1), 'invalidCount');
});

test('写入异常提供稳定分类和原始cause', () => {
  const cause = new Error('字段夹具。'); const error = new WireWriteError('fixture', '字段写入失败。', cause);
  assert.equal(error.name, 'WireWriteError'); assert.equal(error.code, 'fixture'); assert.strictEqual(error.cause, cause);
});

test('patchUInt8 只修订已写字节并保持位置，既有输出副本不改变', () => {
  const writer = createWireWriter(); writer.writeUInt8(2); writer.writeBytes(Buffer.from([3, 4]));
  const before = writer.finish(); const steps = writer.inspect().steps;
  writer.patchUInt8(0, 130); writer.patchUInt8(2, 255);
  assert.equal(writer.position, 3); assert.equal(writer.inspect().steps, steps + 2);
  assert.deepEqual(before, Buffer.from([2, 3, 4]));
  assert.deepEqual(writer.finish(), Buffer.from([130, 3, 255]));
  const snapshot = writer.inspect();
  for (const offset of [-1, 0.5, 3, 4, 200, NaN, Infinity, Number.MAX_SAFE_INTEGER, '0']) rejected(() => writer.patchUInt8(offset, 1), 'invalidOffset');
  for (const value of [-1, 256, 0.5, NaN, Infinity, 1n, '1']) rejected(() => writer.patchUInt8(0, value), 'invalidInteger');
  assert.deepEqual(writer.inspect(), snapshot);
  assert.deepEqual(writer.finish(), Buffer.from([130, 3, 255]));
  rejected(() => createWireWriter().patchUInt8(0, 1), 'invalidOffset');
});

test('patchUInt8 在步骤预算不足时拒绝且不推进位置或预算', () => {
  const writer = createWireWriter({ maxSteps: 1 }); writer.writeUInt8(3); const before = writer.inspect();
  rejected(() => writer.patchUInt8(0, 131), 'stepLimit'); assert.deepEqual(writer.inspect(), before);
});

test('代理字节输入在触发任何陷阱前拒绝且保持写入器状态', () => {
  let calls = 0;
  const payload = new Proxy(Buffer.from([1]), {
    get() { calls += 1; throw new Error('不应读取代理属性。'); },
    getPrototypeOf() { calls += 1; throw new Error('不应读取代理原型。'); },
  });
  const writer = createWireWriter(); writer.writeUInt8(9); const before = writer.inspect();
  rejected(() => writer.writeBytes(payload), 'invalidBytes');
  assert.equal(calls, 0); assert.deepEqual(writer.inspect(), before);
  assert.deepEqual(writer.finish(), Buffer.from([9]));
});