import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { deflateSync, inflateSync } from 'node:zlib';
import { createFrameTransport, FrameTransportError, frameTransportLimits as limits } from '../src/adapters/minecraft/frameTransport.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @param {number} value */
function varint(value) {
  value >>>= 0;
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(value ? byte | 128 : byte); } while (value);
  return Buffer.from(bytes);
}
/** @param {Buffer} body */
function frame(body) { return Buffer.concat([varint(body.length), body]); }
/** @param {Buffer} body @param {number} [length] @param {Buffer} [suffix] */
function compressed(body, length = body.length, suffix = Buffer.alloc(0)) { return frame(Buffer.concat([varint(length), deflateSync(body), suffix])); }
/** @param {Buffer} body */
function uncompressed(body) { return frame(Buffer.concat([Buffer.from([0]), body])); }
function tick() { return new Promise(/** @param {(value?:void)=>void} resolve */ resolve => setImmediate(resolve)); }

/** @template T */
function deferred() {
  /** @type {(value:T)=>void} */ let resolve = () => {};
  /** @type {(error:unknown)=>void} */ let reject = () => {};
  const promise = new Promise(/** @param {(value:T)=>void} yes @param {(error:unknown)=>void} no */ (yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** @param {Partial<Parameters<typeof createFrameTransport>[0]>} [options] */
function fixture(options = {}) {
  const clock = new FakeClock();
  /** @type {Buffer[]} */ const packets = [];
  /** @type {FrameTransportError[]} */ const errors = [];
  const port = createFrameTransport({ ...options, clock,
    onPacket: body => { packets.push(Buffer.from(body)); return options.onPacket?.(body); },
    onError: (error, snapshot) => { errors.push(error); return options.onError?.(error, snapshot); },
  });
  async function cleanup() { port.cancel(); await port.idle(); assert.equal(clock.pendingCount, 0); }
  return { port, clock, packets, errors, cleanup };
}

/** @param {ReturnType<typeof createFrameTransport>} port */
async function drainNative(port) {
  for (let count = 0; port.inspect().nativeJobs && count < 1000; count += 1) {
    await new Promise(/** @param {(value?:void)=>void} resolve */ resolve => setTimeout(resolve, 1));
  }
  assert.equal(port.inspect().nativeJobs, 0);
}

test('公开 zlib 接口核验完整消费、校验尾部及 maxOutputLength', () => {
  const body = Buffer.alloc(2048, 7);
  const packed = deflateSync(body);
  const read = /** @param {Buffer} bytes */ bytes => /** @type {{buffer:Buffer,engine:{bytesWritten:number}}} */(/** @type {unknown} */(inflateSync(bytes, { info: true, maxOutputLength: body.length })));
  const exact = read(packed);
  assert.deepEqual(exact.buffer, body);
  assert.equal(exact.engine.bytesWritten, packed.length);
  assert.equal(read(Buffer.concat([packed, Buffer.from([1, 2])])).engine.bytesWritten, packed.length);
  assert.equal(read(Buffer.concat([packed, packed])).engine.bytesWritten, packed.length);
  assert.throws(() => read(packed.subarray(0, -1)), { code: 'Z_BUF_ERROR' });
  const damaged = Buffer.from(packed); damaged[damaged.length - 1] ^= 1;
  assert.throws(() => read(damaged), { code: 'Z_DATA_ERROR' });
  assert.throws(() => inflateSync(packed, { maxOutputLength: body.length - 1 }), { code: 'ERR_BUFFER_TOO_LARGE' });
});

test('分片、跨分片长度字段、粘包和输入所有权', async t => {
  const f = fixture(); t.after(f.cleanup);
  const first = Buffer.alloc(300, 42);
  const second = Buffer.from([7, 8, 9]);
  const wire = Buffer.concat([frame(first), frame(second)]);
  assert.equal(f.port.decode(wire.subarray(0, 1)), true);
  await f.port.idle();
  assert.equal(f.packets.length, 0);
  const rest = Buffer.from(wire.subarray(1));
  assert.equal(f.port.decode(rest), true); rest.fill(0);
  await f.port.idle();
  assert.deepEqual(f.packets, [first, second]);
  assert.equal(f.port.inspect().queuedInputBytes, 0);
  assert.equal(f.port.inspect().retainedInputBytes, 0);
  assert.deepEqual(f.errors, []);
});

test('Socket读取窗口兼容跨片长度、连续最大帧与多个最短帧', async t => {
  const f = fixture(); t.after(f.cleanup);
  const large = Buffer.alloc(limits.maxFrameBytes, 7), small = Buffer.from([9]);
  const bodies = [large, large, ...Array(limits.maxQueuedFrames + 1).fill(small)];
  const wire = Buffer.concat(bodies.map(frame));
  let offset = 0;
  while (offset < wire.length) {
    const available = f.port.nextReadSize();
    assert.ok(available > 0);
    const end = Math.min(wire.length, offset + (offset < 2 ? 1 : available));
    assert.equal(f.port.decode(wire.subarray(offset, end)), true);
    assert.equal(f.port.nextReadSize(), 0);
    offset = end;
    await f.port.idle();
  }
  f.port.endInput(); await f.port.idle();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.packets, bodies);
  assert.equal(f.port.inspect().retainedInputBytes, 0);
  assert.equal(f.port.nextReadSize(), 0);
});

test('未压缩包体在固定最大边界往返，越界编码拒绝', async t => {
  const f = fixture(); t.after(f.cleanup);
  const body = Buffer.alloc(limits.maxBodyBytes, 13);
  const wire = await f.port.encode(body);
  assert.equal(wire.length, body.length + 3);
  f.port.decode(wire); f.port.endInput();
  await f.port.idle();
  assert.deepEqual(f.packets, [body]);
  assert.equal(f.port.inspect().state, 'ended');
  const other = fixture(); t.after(other.cleanup);
  await assert.rejects(other.port.encode(Buffer.alloc(limits.maxBodyBytes + 1)), { code: 'invalidBodyLength' });
  assert.equal(other.errors.length, 1);
});

test('压缩阈值 0、恰好达到、低于阈值和关闭压缩均可往返', async t => {
  for (const mode of [null, 0, 16]) {
    for (const size of [15, 16]) {
      const f = fixture({ compressionThreshold: mode }); t.after(f.cleanup);
      const body = Buffer.alloc(size, size);
      const wire = await f.port.encode(body);
      f.port.decode(wire.subarray(0, 1)); f.port.decode(wire.subarray(1));
      await f.port.idle();
      assert.deepEqual(f.packets, [body]);
      assert.deepEqual(f.errors, []);
    }
  }
});

test('前包回调同步切换压缩，当前入站稳定且下一入站采用新格式', async t => {
  const bodies = [Buffer.from([1, 2]), Buffer.from([3, 4]), Buffer.from([5, 6])];
  let count = 0;
  const f = fixture({ onPacket: () => { count += 1; if (count === 1) f.port.setCompressionThreshold(0); if (count === 2) f.port.setCompressionThreshold(null); } });
  t.after(f.cleanup);
  f.port.decode(Buffer.concat([frame(bodies[0]), compressed(bodies[1]), frame(bodies[2])]));
  await f.port.idle();
  assert.deepEqual(f.packets, bodies);
  assert.equal(f.port.inspect().compressionThreshold, null);
  assert.deepEqual(f.errors, []);
});

test('已开始的分片帧锁定旧格式，外部 setter 只改变后续入站帧', async t => {
  const f = fixture(); t.after(f.cleanup);
  const oldBody = Buffer.alloc(300, 23);
  const nextBody = Buffer.from([24]);
  const old = frame(oldBody);
  f.port.decode(old.subarray(0, 1));
  await f.port.idle();
  assert.equal(f.port.setCompressionThreshold(0), true);
  f.port.decode(Buffer.concat([old.subarray(1), compressed(nextBody)]));
  await f.port.idle();
  assert.deepEqual(f.packets, [oldBody, nextBody]);
  assert.equal(f.port.inspect().compressionThreshold, 0);
});

test('onPacket 内 setter 后立即 encode 使用新格式，当前及下一入站隔离', async t => {
  const bodies = [Buffer.from([1, 2]), Buffer.from([3, 4]), Buffer.from([5, 6])];
  /** @type {Buffer[]} */ const replies = [];
  let count = 0;
  const f = fixture({ onPacket: async () => {
    count += 1;
    if (count === 1) {
      assert.equal(f.port.setCompressionThreshold(0), true);
      assert.equal(f.port.inspect().compressionThreshold, 0);
      replies.push(await f.port.encode(Buffer.from([11, 12])));
    } else if (count === 2) {
      assert.equal(f.port.setCompressionThreshold(null), true);
      replies.push(await f.port.encode(Buffer.from([13])));
    }
  } });
  t.after(f.cleanup);
  f.port.decode(Buffer.concat([frame(bodies[0]), compressed(bodies[1]), frame(bodies[2])]));
  await f.port.idle();
  assert.deepEqual(f.packets, bodies);
  assert.deepEqual(f.errors, []);
  const replyDecoder = fixture({ compressionThreshold: 0 }); t.after(replyDecoder.cleanup);
  replyDecoder.port.decode(replies[0]); await replyDecoder.port.idle();
  assert.deepEqual(replyDecoder.packets, [Buffer.from([11, 12])]);
  assert.deepEqual(replyDecoder.errors, []);
  assert.deepEqual(replies[1], frame(Buffer.from([13])));
});

test('重复阈值 setter 更新实际编码阈值并保留在途编码快照', async t => {
  const f = fixture({ compressionThreshold: 32 }); t.after(f.cleanup);
  f.port.setCompressionThreshold(0);
  const pending = f.port.encode(Buffer.alloc(16, 33));
  f.port.setCompressionThreshold(null);
  const plain = await f.port.encode(Buffer.from([34]));
  const packed = await pending;
  assert.deepEqual(plain, Buffer.from([1, 34]));
  const decoder = fixture({ compressionThreshold: 0 }); t.after(decoder.cleanup);
  decoder.port.decode(packed); await decoder.port.idle();
  assert.deepEqual(decoder.packets, [Buffer.alloc(16, 33)]);
  assert.equal(f.port.inspect().compressionThreshold, null);
});

test('零、负数、超过三字节及超上限的帧长度立即拒绝', async t => {
  for (const bytes of [Buffer.from([0]), varint(-5), varint(limits.maxFrameBytes + 1), Buffer.from([0x89, 0x80, 0x80, 0x80, 0x80, 0, 1])]) {
    const f = fixture(); t.after(f.cleanup);
    assert.equal(f.port.decode(bytes), false);
    await f.port.idle();
    assert.equal(f.errors[0].code, 'invalidFrameLength');
    assert.equal(f.errors.length, 1);
    assert.equal(f.packets.length, 0);
    assert.equal(f.port.decode(frame(Buffer.from([1]))), false);
  }
});

test('EOF 拒绝残留长度和包体，完整队列在结束前顺序交付', async t => {
  for (const bytes of [Buffer.from([0x80]), Buffer.from([3, 1])]) {
    const f = fixture(); t.after(f.cleanup);
    f.port.decode(bytes); f.port.endInput(); f.port.endInput();
    await f.port.idle();
    assert.equal(f.errors[0].code, 'truncatedFrame');
    assert.equal(f.errors.length, 1);
  }
  const wait = deferred();
  let count = 0;
  const f = fixture({ onPacket: () => ++count === 1 ? wait.promise : undefined }); t.after(f.cleanup);
  f.port.decode(Buffer.concat([frame(Buffer.from([1])), frame(Buffer.from([2]))]));
  await tick();
  f.port.endInput();
  assert.equal(f.port.inspect().state, 'open');
  wait.resolve(undefined); await f.port.idle();
  assert.deepEqual(f.packets, [Buffer.from([1]), Buffer.from([2])]);
  assert.equal(f.port.inspect().state, 'ended');
  assert.equal(f.clock.pendingCount, 0);
});

test('EOF 的真实截断不等待不合作回调，迟到拒绝被消费', async t => {
  const wait = deferred();
  const f = fixture({ onPacket: () => wait.promise }); t.after(f.cleanup);
  f.port.decode(Buffer.concat([frame(Buffer.from([1])), Buffer.from([3, 2])]));
  await tick();
  assert.equal(f.packets.length, 1);
  f.port.endInput(); await f.port.idle();
  assert.equal(f.port.inspect().terminal?.code, 'truncatedFrame');
  assert.equal(f.errors.length, 1);
  assert.equal(f.clock.pendingCount, 0);
  wait.reject(new Error('迟到回调')); await tick();
  assert.equal(f.packets.length, 1);
});

test('压缩声明负数、超限、截断和空包体拒绝', async t => {
  for (const payload of [varint(-1), varint(limits.maxBodyBytes + 1), Buffer.from([0x80]), Buffer.from([0])]) {
    const f = fixture({ compressionThreshold: 0 }); t.after(f.cleanup);
    f.port.decode(frame(payload)); await f.port.idle();
    assert.equal(f.errors.length, 1);
    assert.equal(f.packets.length, 0);
    assert.equal(f.port.inspect().state, 'error');
  }
});

test('压缩形式必须符合阈值，精确解压长度及输出上限', async t => {
  const body = Buffer.alloc(16, 8);
  const cases = [
    { bytes: compressed(body), threshold: 17, code: 'compressedBelowThreshold' },
    { bytes: uncompressed(body), threshold: 16, code: 'uncompressedAtThreshold' },
    { bytes: uncompressed(body), threshold: 0, code: 'uncompressedAtThreshold' },
    { bytes: compressed(body, 17), threshold: 0, code: 'decompressedLengthMismatch' },
    { bytes: compressed(body, 15), threshold: 0, code: 'invalidCompressedBody' },
  ];
  for (const entry of cases) {
    const f = fixture({ compressionThreshold: entry.threshold }); t.after(f.cleanup);
    f.port.decode(entry.bytes); await f.port.idle();
    assert.equal(f.errors[0].code, entry.code);
    assert.equal(f.errors.length, 1);
    assert.equal(f.packets.length, 0);
  }
});

test('严格 zlib 拒绝尾随字节、第二流、缺尾部、坏校验和无效数据', async t => {
  const body = Buffer.alloc(64, 8);
  const packed = deflateSync(body);
  const damaged = Buffer.from(packed); damaged[damaged.length - 1] ^= 1;
  const inputs = [Buffer.concat([packed, Buffer.from([1])]), Buffer.concat([packed, packed]), packed.subarray(0, -1), packed.subarray(0, -4), damaged, Buffer.from([0, 0, 0])];
  for (const input of inputs) {
    const f = fixture({ compressionThreshold: 0 }); t.after(f.cleanup);
    f.port.decode(frame(Buffer.concat([varint(body.length), input]))); await f.port.idle();
    assert.equal(f.errors.length, 1);
    assert.equal(f.packets.length, 0);
    assert.equal(f.port.inspect().state, 'error');
  }
});

test('输入字节、分片和排队帧预算分别有界', async t => {
  const bytes = fixture(); t.after(bytes.cleanup);
  assert.equal(bytes.port.decode(Buffer.alloc(limits.maxInputBytes + 1)), false);
  assert.equal(bytes.errors[0].code, 'decodeBufferBudget');
  const segments = fixture(); t.after(segments.cleanup);
  segments.port.decode(varint(limits.maxFrameBytes));
  for (let index = 1; index < limits.maxInputChunks; index += 1) assert.equal(segments.port.decode(Buffer.from([1])), true);
  assert.equal(segments.port.decode(Buffer.from([1])), false);
  assert.equal(segments.errors[0].code, 'decodeBufferBudget');
  const queue = fixture(); t.after(queue.cleanup);
  assert.equal(queue.port.decode(Buffer.concat(Array.from({ length: limits.maxQueuedFrames + 1 }, () => frame(Buffer.from([1]))))), false);
  assert.equal(queue.errors[0].code, 'decodeQueueBudget');
  assert.equal(queue.packets.length, 0);
});

test('编码字节与并发预算在 await 前领取，越界唯一终止', async t => {
  for (const byteBudget of [false, true]) {
    const f = fixture({ compressionThreshold: 0 }); t.after(f.cleanup);
    const count = byteBudget ? 3 : limits.maxEncodeOperations + 1;
    const body = Buffer.alloc(byteBudget ? limits.maxBodyBytes : 32, 7);
    const operations = Array.from({ length: count }, () => f.port.encode(body));
    const result = await Promise.allSettled(operations);
    assert.ok(result.every(entry => entry.status === 'rejected'));
    await f.port.idle();
    assert.equal(f.errors.length, 1);
    assert.equal(f.errors[0].code, 'encodeBudget');
    assert.equal(f.port.inspect().encodingCount, 0);
    assert.equal(f.port.inspect().encodingBytes, 0);
    await drainNative(f.port);
  }
});

test('cancel 唯一终态，永不完成的回调和迟到拒绝不阻塞 idle', async t => {
  const wait = deferred();
  const f = fixture({ onPacket: () => wait.promise }); t.after(f.cleanup);
  f.port.decode(Buffer.concat([frame(Buffer.from([1])), frame(Buffer.from([2]))]));
  await tick();
  const terminal = f.port.cancel('requested');
  assert.equal(f.port.cancel('again'), terminal);
  await f.port.idle();
  assert.equal(f.clock.pendingCount, 0);
  wait.reject(new Error('迟到失败')); await tick();
  assert.deepEqual(f.packets, [Buffer.from([1])]);
  assert.deepEqual(f.errors, []);
  assert.equal(f.port.inspect().terminal, terminal);
});

test('FakeClock 超时及迟到时钟回调都拒绝继续交付', async t => {
  for (const deferCallbacks of [false, true]) {
    const wait = deferred();
    const f = fixture({ onPacket: () => wait.promise }); t.after(f.cleanup);
    f.port.decode(Buffer.concat([frame(Buffer.from([1])), frame(Buffer.from([2]))]));
    await tick();
    assert.equal(f.clock.pendingCount, 1);
    f.clock.advanceTo(1000, { deferCallbacks });
    if (deferCallbacks) wait.resolve(undefined);
    await f.port.idle();
    assert.equal(f.errors.length, 1);
    assert.equal(f.errors[0].code, 'packetTimeout');
    assert.equal(f.packets.length, 1);
    assert.equal(f.clock.pendingCount, 0);
    wait.reject(new Error('迟到拒绝')); await tick();
  }
});

test('在途真实 zlib 编码取消后不返回网络帧，迟到结果仅清理', async t => {
  const f = fixture({ compressionThreshold: 0 }); t.after(f.cleanup);
  const result = f.port.encode(Buffer.alloc(limits.maxBodyBytes, 9));
  assert.equal(f.port.inspect().nativeJobs, 1);
  f.port.cancel();
  await assert.rejects(result, { code: 'cancelled' });
  await f.port.idle();
  await drainNative(f.port);
  assert.equal(f.port.inspect().encodingCount, 0);
  assert.equal(f.clock.pendingCount, 0);
});

test('处理开始前已到期不调用包体回调，时钟倒退进入错误端口', async () => {
  for (const rewind of [false, true]) {
    const clock = new FakeClock();
    let reads = 0;
    let callbacks = 0;
    /** @type {FrameTransportError[]} */ const errors = [];
    const port = createFrameTransport({
      clock: {
        nowMonoMs: () => rewind ? (++reads === 1 ? 10 : 9) : clock.nowMonoMs(),
        waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal),
        scheduleAt: (deadline, callback) => { const cancel = clock.scheduleAt(deadline, callback); if (!rewind) clock.advanceTo(deadline, { deferCallbacks: true }); return cancel; },
      },
      onPacket: () => { callbacks += 1; }, onError: error => errors.push(error),
    });
    port.decode(frame(Buffer.from([1]))); await port.idle();
    assert.equal(callbacks, 0);
    assert.equal(errors[0].code, rewind ? 'invalidClock' : 'packetTimeout');
    assert.equal(clock.pendingCount, 0);
  }
});

test('并发 idle 共用有界等待端口', async t => {
  const wait = deferred();
  const f = fixture({ onPacket: () => wait.promise }); t.after(f.cleanup);
  f.port.decode(frame(Buffer.from([1])));
  const first = f.port.idle();
  const second = f.port.idle();
  assert.equal(first, second);
  await tick();
  f.port.cancel();
  assert.equal(await first, await second);
});

test('在途真实 zlib 解码取消后不发布包体', async () => {
  const clock = new FakeClock();
  /** @type {ReturnType<typeof createFrameTransport>} */ let port;
  let jobsAtCancel = 0;
  /** @type {Buffer[]} */ const packets = [];
  port = createFrameTransport({
    clock: { nowMonoMs: () => clock.nowMonoMs(), waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal),
      scheduleAt: (deadline, callback) => { const cancel = clock.scheduleAt(deadline, callback); queueMicrotask(() => { jobsAtCancel = port.inspect().nativeJobs; port.cancel(); }); return cancel; } },
    compressionThreshold: 0, onPacket: body => packets.push(body), onError: () => {},
  });
  port.decode(compressed(Buffer.alloc(limits.maxBodyBytes, 10)));
  await port.idle();
  assert.equal(jobsAtCancel, 1);
  assert.equal(packets.length, 0);
  await drainNative(port);
  assert.equal(clock.pendingCount, 0);
});

test('同步重入最多处理一轮后让出主线程，错误端口重入不能恢复', async t => {
  let count = 0;
  const f = fixture({ onPacket: () => { count += 1; f.port.decode(frame(Buffer.from([1]))); }, onError: () => { f.port.decode(frame(Buffer.from([2]))); f.port.cancel(); throw new Error('错误回调'); } });
  t.after(f.cleanup);
  f.port.decode(frame(Buffer.from([1])));
  await tick();
  assert.equal(count, limits.framesPerTurn);
  f.port.decode(Buffer.from([0]));
  await f.port.idle();
  assert.equal(f.errors.length, 1);
  assert.equal(f.port.inspect().state, 'error');
  assert.equal(count, limits.framesPerTurn);
});

test('包体回调同步抛错、异步拒绝均进入唯一错误端口', async t => {
  for (const asyncFailure of [false, true]) {
    const f = fixture({ onPacket: () => { if (asyncFailure) return Promise.reject(new Error('异步失败')); throw new Error('同步失败'); } }); t.after(f.cleanup);
    f.port.decode(Buffer.concat([frame(Buffer.from([1])), frame(Buffer.from([2]))]));
    await f.port.idle();
    assert.equal(f.errors[0].code, 'packetCallbackFailed');
    assert.equal(f.errors.length, 1);
    assert.equal(f.packets.length, 1);
  }
});

test('实例的缓冲、压缩模式、终态和编码相互隔离', async t => {
  const first = fixture(); const second = fixture({ compressionThreshold: 0 }); t.after(first.cleanup); t.after(second.cleanup);
  first.port.decode(Buffer.from([3, 1]));
  second.port.decode(compressed(Buffer.from([2])));
  first.port.endInput();
  await Promise.all([first.port.idle(), second.port.idle()]);
  assert.equal(first.port.inspect().state, 'error');
  assert.equal(second.port.inspect().state, 'open');
  assert.equal(second.port.inspect().compressionThreshold, 0);
  const wire = await second.port.encode(Buffer.from([3]));
  second.port.decode(wire); await second.port.idle();
  assert.deepEqual(second.packets, [Buffer.from([2]), Buffer.from([3])]);
  assert.deepEqual(second.errors, []);
});

test('阈值及内部处理期限校验，终态后各端口拒绝恢复', async t => {
  for (const mode of [-1, 0.5, Infinity, NaN, 2147483648]) assert.throws(() => fixture({ compressionThreshold: mode }), RangeError);
  for (const packetTimeoutMs of [-1, 0, Infinity, NaN, 10001]) assert.throws(() => fixture({ packetTimeoutMs }), RangeError);
  const f = fixture(); t.after(f.cleanup);
  assert.equal(f.port.setCompressionThreshold(-1), false);
  const terminal = f.port.inspect().terminal;
  assert.equal(f.port.setCompressionThreshold(0), false);
  assert.equal(f.port.decode(frame(Buffer.from([1]))), false);
  f.port.endInput(); f.port.cancel();
  await assert.rejects(f.port.encode(Buffer.from([1])), { code: 'invalidCompressionThreshold' });
  assert.equal(f.port.inspect().terminal, terminal);
  assert.equal(f.errors.length, 1);
});

test('运行模块的回调错误与错误端口拒绝均不写 stdout/stderr', async () => {
  const source = `import {createFrameTransport} from ${JSON.stringify(new URL('../src/adapters/minecraft/frameTransport.js', import.meta.url).href)};\nimport {FakeClock} from ${JSON.stringify(new URL('./helpers/fakeClock.js', import.meta.url).href)};\nconst port=createFrameTransport({clock:new FakeClock(),onPacket:()=>Promise.reject(new Error('回调失败')),onError:()=>Promise.reject(new Error('错误端口失败'))});\nport.decode(Buffer.from([1,42]));await port.idle();if(port.inspect().terminal?.code!=='packetCallbackFailed')process.exitCode=1;`;
  const result = await new Promise(/** @param {(value:{code:number|null,stdout:string,stderr:string})=>void} resolve */ (resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = '';
    const timeout = setTimeout(() => child.kill(), 3000);
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', code => { clearTimeout(timeout); resolve({ code, stdout, stderr }); });
  });
  assert.deepEqual(result, { code: 0, stdout: '', stderr: '' });
});


test('压缩阈值超过包体上限仍使用DataLength零封套，完整signed32上界可往返',async t=>{
  const body=Buffer.from([7,8,9]);
  for(const threshold of [limits.maxBodyBytes+1,2147483647]){
    const f=fixture({compressionThreshold:threshold});t.after(f.cleanup);
    assert.deepEqual(await f.port.encode(body),Buffer.from([4,0,7,8,9]));
    f.port.decode(Buffer.from([4,0,7,8,9]));await f.port.idle();
    assert.deepEqual(f.packets,[body]);assert.deepEqual(f.errors,[]);
    assert.equal(f.port.inspect().compressionThreshold,threshold);
  }
});

test('较大阈值通知在旧格式读完后切换，下个同批帧及即时回复使用零封套',async t=>{
  let count=0;
  /** @type {Buffer[]} */const replies=[];
  const f=fixture({onPacket:async()=>{count++;if(count===1){assert.equal(f.port.setCompressionThreshold(2147483647),true);replies.push(await f.port.encode(Buffer.from([9])));}}});t.after(f.cleanup);
  f.port.decode(Buffer.from([1,42,2,0,43]));await f.port.idle();
  assert.deepEqual(f.packets,[Buffer.from([42]),Buffer.from([43])]);
  assert.deepEqual(replies,[Buffer.from([2,0,9])]);assert.deepEqual(f.errors,[]);
});


test('原生作业收尾仅在终态可用，无作业仍核验期限并复用首个Promise', async () => {
  const f = fixture();
  await assert.rejects(f.port.waitForNativeJobs(100), { code: 'nativeJobsOpen' });
  assert.equal(f.port.inspect().state, 'open');
  f.port.cancel('requested');
  const first = f.port.waitForNativeJobs(100);
  assert.equal(f.port.waitForNativeJobs(200), first);
  const snapshot = await first;
  assert.equal(snapshot.nativeJobs, 0); assert.equal(snapshot.state, 'cancelled'); assert.equal(Object.isFrozen(snapshot), true);
  f.clock.advanceTo(300);
  assert.equal(f.port.waitForNativeJobs(400), first); assert.equal(await first, snapshot);
  assert.equal(f.clock.pendingCount, 0); assert.deepEqual(f.errors, []);
  for (const state of ['ended', 'error']) {
    const other = fixture();
    if (state === 'ended') other.port.endInput(); else other.port.decode(Buffer.from([0]));
    await other.port.idle();
    const result = await other.port.waitForNativeJobs(100);
    assert.equal(result.state, state); assert.equal(result.nativeJobs, 0); assert.equal(other.clock.pendingCount, 0);
  }
});

test('原生作业收尾拒绝非数值代理与非有限期限，零作业恰好到期也拒绝', async () => {
  let traps = 0;
  const proxy = new Proxy({}, { get: () => { traps += 1; throw new Error('不能访问代理'); } });
  const revoked = Proxy.revocable({}, {}); revoked.revoke();
  const f = fixture(); f.port.cancel();
  for (const deadline of [proxy, revoked.proxy, new Number(100), undefined, null, '100', NaN, Infinity, -Infinity, -1]) {
    await assert.rejects(f.port.waitForNativeJobs(/** @type {any} */(deadline)), { code: 'invalidNativeJobsDeadline' });
  }
  const first = f.port.waitForNativeJobs(100);
  await first;
  await assert.rejects(f.port.waitForNativeJobs(NaN), { code: 'invalidNativeJobsDeadline' });
  assert.equal(f.port.waitForNativeJobs(200), first); assert.equal(traps, 0); assert.equal(f.clock.pendingCount, 0);
  const expired = fixture(); expired.port.cancel(); expired.clock.advanceTo(100);
  await assert.rejects(expired.port.waitForNativeJobs(100), { code: 'nativeJobsTimeout' });
  assert.equal(expired.clock.pendingCount, 0); assert.equal(expired.port.inspect().nativeJobs, 0);
});

test('取消后的真实deflate作业仍在idle外存活，收尾等待原生回调归零', async () => {
  const f = fixture({ compressionThreshold: 0 });
  const encoded = f.port.encode(Buffer.alloc(limits.maxBodyBytes, 9));
  assert.equal(f.port.inspect().nativeJobs, 1);
  const terminal = f.port.cancel('requested');
  const waiting = f.port.waitForNativeJobs(100);
  assert.equal(f.port.waitForNativeJobs(500), waiting);
  let completed = false; void waiting.then(() => { completed = true; });
  await assert.rejects(encoded, { code: 'requested' });
  const logicalIdle = await f.port.idle();
  assert.equal(logicalIdle.nativeJobs, 1); assert.equal(completed, false); assert.equal(f.clock.pendingCount, 1);
  const snapshot = await waiting;
  assert.equal(snapshot.nativeJobs, 0); assert.equal(f.port.inspect().nativeJobs, 0);
  assert.equal(f.port.inspect().terminal, terminal); assert.equal(f.clock.pendingCount, 0); assert.deepEqual(f.errors, []);
});

test('取消后的真实inflate成功和失败回调均通知收尾，迟到结果不发布包体', async () => {
  for (const malformed of [false, true]) {
    const clock = new FakeClock(); let scheduledCancellation = false;
    /** @type {ReturnType<typeof createFrameTransport>} */ let port;
    /** @type {Promise<import('../src/adapters/minecraft/frameTransport.js').Snapshot>|null} */ let waiting = null;
    /** @type {Buffer[]} */ const packets = [];
    /** @type {FrameTransportError[]} */ const errors = [];
    let jobsAtCancel = 0;
    port = createFrameTransport({ compressionThreshold: 0,
      clock: { nowMonoMs: () => clock.nowMonoMs(), waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal),
        scheduleAt: (deadline, callback) => {
          const cancel = clock.scheduleAt(deadline, callback);
          if (!scheduledCancellation) { scheduledCancellation = true; queueMicrotask(() => {
            jobsAtCancel = port.inspect().nativeJobs; port.cancel('requested'); waiting = port.waitForNativeJobs(100);
          }); }
          return cancel;
        } },
      onPacket: body => packets.push(body), onError: error => errors.push(error),
    });
    const body = Buffer.alloc(limits.maxBodyBytes, 10);
    port.decode(malformed ? frame(Buffer.concat([varint(body.length), Buffer.from([0, 0, 0])])) : compressed(body));
    await port.idle(); assert.equal(jobsAtCancel, 1); assert.equal(port.inspect().nativeJobs, 1); assert.ok(waiting);
    const snapshot = await /** @type {Promise<import('../src/adapters/minecraft/frameTransport.js').Snapshot>} */(/** @type {unknown} */(waiting));
    assert.equal(snapshot.nativeJobs, 0); assert.equal(port.inspect().nativeJobs, 0); assert.equal(clock.pendingCount, 0);
    assert.deepEqual(packets, []); assert.deepEqual(errors, []); assert.equal(port.inspect().terminal?.code, 'requested');
  }
});

test('首个原生收尾绝对期限不能延长，超时保留真实计数且迟到回调不改已拒结果', async () => {
  const f = fixture({ compressionThreshold: 0 });
  const encoded = f.port.encode(Buffer.alloc(limits.maxBodyBytes, 11));
  const terminal = f.port.cancel('requested');
  const waiting = f.port.waitForNativeJobs(100);
  assert.equal(f.port.waitForNativeJobs(10000), waiting);
  const outcome = assert.rejects(waiting, { code: 'nativeJobsTimeout' });
  f.clock.advanceTo(100);
  assert.equal(f.port.inspect().nativeJobs, 1); await outcome;
  await assert.rejects(encoded, { code: 'requested' }); await f.port.idle();
  assert.equal(f.clock.pendingCount, 0); assert.equal(f.port.inspect().terminal, terminal);
  await drainNative(f.port);
  assert.equal(f.port.waitForNativeJobs(10000), waiting);
  await assert.rejects(waiting, { code: 'nativeJobsTimeout' });
  assert.equal(f.port.inspect().terminal, terminal); assert.deepEqual(f.errors, []);
});

test('收尾计时器延迟时真实回调仍核验now等于期限，不能把已到期排空算成功', async () => {
  const f = fixture({ compressionThreshold: 0 });
  const encoded = f.port.encode(Buffer.alloc(limits.maxBodyBytes, 12));
  f.port.cancel();
  const waiting = f.port.waitForNativeJobs(100); const outcome = assert.rejects(waiting, { code: 'nativeJobsTimeout' });
  f.clock.advanceTo(100, { deferCallbacks: true });
  await assert.rejects(encoded, { code: 'cancelled' }); await outcome;
  assert.equal(f.port.inspect().nativeJobs, 0); assert.equal(f.clock.pendingCount, 0);
  assert.equal(f.port.inspect().state, 'cancelled'); assert.deepEqual(f.errors, []);
});

test('无作业收尾核验时钟异常、倒退和重入，异常Promise保持稳定', async () => {
  for (const sample of [() => NaN, () => Infinity, () => -1, () => { throw new Error('时钟异常'); }]) {
    const clock = new FakeClock();
    const port = createFrameTransport({ clock: { nowMonoMs: sample, waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal), scheduleAt: (deadline, callback) => clock.scheduleAt(deadline, callback) }, onPacket: () => {}, onError: () => {} });
    port.cancel(); const first = port.waitForNativeJobs(100);
    await assert.rejects(first, error => error instanceof FrameTransportError && ['invalidClock', 'nativeJobsWaitFailed'].includes(error.code));
    assert.equal(port.waitForNativeJobs(200), first); assert.equal(clock.pendingCount, 0);
  }
  const clock = new FakeClock();
  /** @type {ReturnType<typeof createFrameTransport>} */ let port;
  /** @type {Promise<import('../src/adapters/minecraft/frameTransport.js').Snapshot>|null} */ let nested = null;
  port = createFrameTransport({ clock: { nowMonoMs: () => { nested = port.waitForNativeJobs(500); return clock.nowMonoMs(); }, waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal), scheduleAt: (deadline, callback) => clock.scheduleAt(deadline, callback) }, onPacket: () => {}, onError: () => {} });
  port.cancel(); const first = port.waitForNativeJobs(100);
  assert.equal(nested, first); assert.equal((await first).nativeJobs, 0); assert.equal(clock.pendingCount, 0);
});

test('原生收尾计时器安装、同步到期与回调时钟异常均释放自身等待', async () => {
  for (const kind of ['install', 'synchronous', 'callback']) {
    const clock = new FakeClock(); let closing = false; let invalidTime = false; let releases = 0;
    const port = createFrameTransport({ compressionThreshold: 0,
      clock: { nowMonoMs: () => { if (invalidTime) throw new Error('回调时钟失败'); return clock.nowMonoMs(); }, waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal),
        scheduleAt: (deadline, callback) => {
          if (closing && kind === 'install') throw new Error('安装失败');
          const cancel = clock.scheduleAt(deadline, callback);
          if (closing && kind === 'synchronous') clock.advanceTo(deadline);
          return () => { releases += 1; cancel(); };
        } }, onPacket: () => {}, onError: () => {},
    });
    const encoded = port.encode(Buffer.alloc(limits.maxBodyBytes, 13)); port.cancel(); closing = true;
    const before = releases; const waiting = port.waitForNativeJobs(100);
    const expected = kind === 'synchronous' ? 'nativeJobsTimeout' : 'nativeJobsWaitFailed';
    const outcome = assert.rejects(waiting, { code: expected });
    if (kind === 'callback') { invalidTime = true; clock.advanceTo(100); }
    await outcome; await assert.rejects(encoded, { code: 'cancelled' }); await port.idle();
    assert.equal(clock.pendingCount, 0); assert.equal(releases - before, kind === 'install' ? 0 : 1);
    await drainNative(port); assert.equal(port.inspect().state, 'cancelled'); assert.equal(port.waitForNativeJobs(200), waiting);
    await assert.rejects(waiting, { code: expected });
  }
});

test('原生收尾取消计时器抛错或异步拒绝时不宣告成功且不遗留计时器', async () => {
  for (const asynchronous of [false, true]) {
    const clock = new FakeClock(); let closing = false;
    const port = createFrameTransport({ compressionThreshold: 0,
      clock: { nowMonoMs: () => clock.nowMonoMs(), waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal), scheduleAt: (deadline, callback) => {
        const cancel = clock.scheduleAt(deadline, callback);
        if (!closing) return cancel;
        return () => { cancel(); if (asynchronous) return Promise.reject(new Error('异步释放失败')); throw new Error('释放失败'); };
      } }, onPacket: () => {}, onError: () => {},
    });
    const encoded = port.encode(Buffer.alloc(limits.maxBodyBytes, 14)); port.cancel(); closing = true;
    const waiting = port.waitForNativeJobs(100); const outcome = assert.rejects(waiting, { code: 'nativeJobsTimerFailed' });
    await assert.rejects(encoded, { code: 'cancelled' }); await outcome; await tick();
    assert.equal(port.inspect().nativeJobs, 0); assert.equal(clock.pendingCount, 0); assert.equal(port.inspect().state, 'cancelled');
    assert.equal(port.waitForNativeJobs(200), waiting);
  }
});

test('两个实例原生收尾、期限与迟到回收互不影响', async () => {
  const first = fixture({ compressionThreshold: 0 }); const second = fixture({ compressionThreshold: 0 });
  const firstEncoded = first.port.encode(Buffer.alloc(limits.maxBodyBytes, 15)); const secondEncoded = second.port.encode(Buffer.alloc(limits.maxBodyBytes, 16));
  const firstTerminal = first.port.cancel('first'); const secondTerminal = second.port.cancel('second');
  const firstWaiting = first.port.waitForNativeJobs(10); const secondWaiting = second.port.waitForNativeJobs(100);
  const firstOutcome = assert.rejects(firstWaiting, { code: 'nativeJobsTimeout' });
  first.clock.advanceTo(10);
  await Promise.all([firstOutcome, assert.rejects(firstEncoded, { code: 'first' }), assert.rejects(secondEncoded, { code: 'second' })]);
  const snapshot = await secondWaiting;
  assert.equal(snapshot.nativeJobs, 0); assert.equal(second.clock.pendingCount, 0); assert.equal(second.port.inspect().terminal, secondTerminal);
  await drainNative(first.port); assert.equal(first.port.inspect().terminal, firstTerminal);
  await assert.rejects(firstWaiting, { code: 'nativeJobsTimeout' }); assert.equal(first.clock.pendingCount, 0);
  assert.deepEqual(first.errors, []); assert.deepEqual(second.errors, []);
});


test('原生收尾对提前或无效计时器拒绝，释放计时器后的到期与倒退仍不得成功', async () => {
  for (const kind of ['early', 'missing', 'deadline', 'rewind']) {
    const clock = new FakeClock(); let closing = false;
    const port = createFrameTransport({ compressionThreshold: 0,
      clock: { nowMonoMs: () => clock.nowMonoMs(), waitUntil: (deadline, signal) => clock.waitUntil(deadline, signal), scheduleAt: (deadline, callback) => {
        if (closing && kind === 'missing') return /** @type {any} */(undefined);
        const cancel = clock.scheduleAt(deadline, callback);
        if (closing && kind === 'early') callback();
        return () => { cancel(); if (closing && kind === 'deadline') clock.advanceTo(deadline); if (closing && kind === 'rewind') clock.time = 9; };
      } }, onPacket: () => {}, onError: () => {},
    });
    const encoded = port.encode(Buffer.alloc(limits.maxBodyBytes, 17)); port.cancel(); closing = true;
    if (kind === 'rewind') clock.advanceTo(10);
    const waiting = port.waitForNativeJobs(100);
    const code = kind === 'early' ? 'nativeJobsTimerEarly' : kind === 'missing' ? 'nativeJobsTimerFailed' : kind === 'deadline' ? 'nativeJobsTimeout' : 'invalidClock';
    const outcome = assert.rejects(waiting, { code });
    await assert.rejects(encoded, { code: 'cancelled' }); await outcome; await drainNative(port);
    assert.equal(clock.pendingCount, 0); assert.equal(port.inspect().nativeJobs, 0); assert.equal(port.inspect().state, 'cancelled');
    assert.equal(port.waitForNativeJobs(200), waiting);
  }
});

test('原生zlib启动同步抛错时计数仍归零，终态收尾不留下等待', async () => {
  const source = `import assert from 'node:assert/strict';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {createFrameTransport} from ${JSON.stringify(new URL('../src/adapters/minecraft/frameTransport.js', import.meta.url).href)};
import {FakeClock} from ${JSON.stringify(new URL('./helpers/fakeClock.js', import.meta.url).href)};
const zlib=createRequire(import.meta.url)('node:zlib');
zlib.deflate=()=>{throw new Error('原生构造失败');};
zlib.inflate=()=>{throw new Error('原生构造失败');};
syncBuiltinESMExports();
for(const mode of ['encode','decode']){
 const clock=new FakeClock();const errors=[];
 const port=createFrameTransport({clock,compressionThreshold:0,onPacket:()=>assert.fail('不应交付'),onError:error=>errors.push(error)});
 if(mode==='encode')await assert.rejects(port.encode(Buffer.from([1])),{code:'compressionFailed'});
 else{port.decode(Buffer.from([4,1,0,0,0]));await port.idle();assert.equal(errors[0].code,'invalidCompressedBody');}
 assert.equal(port.inspect().nativeJobs,0);
 const snapshot=await port.waitForNativeJobs(100);assert.equal(snapshot.nativeJobs,0);assert.equal(snapshot.state,'error');assert.equal(clock.pendingCount,0);
}`;
  const result = await new Promise(/** @param {(value:{code:number|null,stdout:string,stderr:string})=>void} resolve */ (resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = ''; const timer = setTimeout(() => child.kill(), 3000);
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({code, stdout, stderr}); });
  });
  assert.deepEqual(result, {code: 0, stdout: '', stderr: ''});
});

test('真实zlib完成回调在原生收尾安装与时钟读取内重入时，成功必须等待外层核验及真实释放', async () => {
  const source = `import assert from 'node:assert/strict';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {createFrameTransport} from ${JSON.stringify(new URL('../src/adapters/minecraft/frameTransport.js', import.meta.url).href)};
import {FakeClock} from ${JSON.stringify(new URL('./helpers/fakeClock.js', import.meta.url).href)};
const zlib=createRequire(import.meta.url)('node:zlib');const original=zlib.deflate;
const cases=['success','releaseThrow','releaseAsync','missingRelease','installThrow','installDeadline','releaseDeadline','clockOld','clockNaN','clockThrow','clockNew'];
try{
 for(const kind of cases){
  const base=new FakeClock(10);let phase=false,transferred=false,transfers=0,cancelCalls=0,genuine=false;
  let held=()=>{},announce=()=>{};
  const nativeReady=new Promise(resolve=>{announce=resolve;});
  const transfer=()=>{if(transferred)return;transferred=true;transfers++;held();};
  zlib.deflate=(input,options,callback)=>original(input,options,(error,result)=>{genuine=error===null&&Buffer.isBuffer(result);held=()=>callback(error,result);announce();});
  syncBuiltinESMExports();
  const clock={
   nowMonoMs:()=>{
    if(phase&&kind.startsWith('clock')&&!transferred){
     base.advanceTo(20);transfer();
     if(kind==='clockOld')return 0;
     if(kind==='clockNaN')return NaN;
     if(kind==='clockThrow')throw new Error('外层时钟读取失败');
    }
    return base.nowMonoMs();
   },
   waitUntil:(deadline,signal)=>base.waitUntil(deadline,signal),
   scheduleAt:(deadline,callback)=>{
    const cancel=base.scheduleAt(deadline,callback);
    if(!phase)return cancel;
    transfer();
    if(kind==='missingRelease'||kind==='installThrow'){cancel();if(kind==='installThrow')throw new Error('安装期间回调后的失败');return undefined;}
    if(kind==='installDeadline')base.advanceTo(deadline,{deferCallbacks:true});
    return()=>{
     cancelCalls++;cancel();
     if(kind==='releaseThrow')throw new Error('释放失败');
     if(kind==='releaseAsync')return Promise.reject(new Error('异步释放失败'));
     if(kind==='releaseDeadline')base.advanceTo(deadline,{deferCallbacks:true});
    };
   }
  };
  const errors=[];
  const frame=createFrameTransport({clock,compressionThreshold:0,onPacket:()=>assert.fail('不应交付包体'),onError:error=>errors.push(error)});
  try{
   const encoded=frame.encode(Buffer.alloc(65536,9));const consumed=encoded.catch(error=>error.code);
   await nativeReady;assert.equal(genuine,true,kind);assert.equal(frame.inspect().nativeJobs,1,kind);
   const terminal=frame.cancel('fixture');assert.equal(await consumed,'fixture',kind);
   assert.equal((await frame.idle()).nativeJobs,1,kind);
   phase=true;const first=frame.waitForNativeJobs(100);assert.equal(frame.waitForNativeJobs(10000),first,kind);
   const expected=kind==='releaseThrow'||kind==='releaseAsync'||kind==='missingRelease'?'nativeJobsTimerFailed':kind==='installThrow'||kind==='clockThrow'?'nativeJobsWaitFailed':kind==='installDeadline'||kind==='releaseDeadline'?'nativeJobsTimeout':kind==='clockOld'||kind==='clockNaN'?'invalidClock':null;
   if(expected)await assert.rejects(first,{code:expected},kind);
   else{const snapshot=await first;assert.equal(snapshot.nativeJobs,0,kind);assert.equal(snapshot.terminal,terminal,kind);}
   assert.equal(transfers,1,kind);assert.equal(frame.inspect().nativeJobs,0,kind);assert.equal(frame.inspect().terminal,terminal,kind);
   assert.equal(base.pendingCount,0,kind);assert.deepEqual(errors,[],kind);
   if(kind.startsWith('clock'))assert.equal(cancelCalls,0,kind);
   else if(!['missingRelease','installThrow'].includes(kind))assert.equal(cancelCalls,1,kind);
   assert.equal(frame.waitForNativeJobs(10000),first,kind);
   if(expected)await assert.rejects(first,{code:expected},kind);
  }finally{transfer();frame.cancel();await frame.idle();}
 }
}finally{zlib.deflate=original;syncBuiltinESMExports();}
`;
  const result = await new Promise(/** @param {(value:{code:number|null,stdout:string,stderr:string})=>void} resolve */ (resolve, reject) => {
    const child = spawn(process.execPath, ['--unhandled-rejections=strict', '--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = ''; const timer = setTimeout(() => child.kill(), 5000);
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({code, stdout, stderr}); });
  });
  assert.deepEqual(result, {code: 0, stdout: '', stderr: ''});
});
