import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { EventEmitter, getEventListeners } from 'node:events';
import { createOrderedPacketSender, OrderedPacketSenderError, orderedSenderLimits, readOrderedWriteAttempt } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createSendGuard } from '../src/sessions/sendGuard.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @import { SessionSnapshot } from '../src/contracts/kernel.js' */
/** @import { WriteAcceptance } from '../src/adapters/minecraft/orderedPacketSender.js' */
/** @import { ControlLease, ControlResource } from '../src/scheduler/controlArbiter.js' */
/** @typedef {(error?:Error|null)=>void} WriteCallback */
/** @typedef {{encode?:(body:Buffer)=>Buffer|Promise<Buffer>,isCurrent?:()=>boolean,isConnected?:()=>boolean,clock?:FakeClock,socket?:FakeSocket}} FixtureOptions */

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    /** @type {Buffer[]} */ this.writes = [];
    /** @type {WriteCallback[]} */ this.callbacks = [];
    /** @type {((frame:Buffer,callback:WriteCallback)=>boolean)|null} */ this.behavior = null;
    this.writable = true; this.endCalls = 0; this.destroyCalls = 0;
  }
  /** @param {Buffer} frame @param {WriteCallback} callback */
  write(frame, callback) {
    this.writes.push(Buffer.from(frame)); this.callbacks.push(callback);
    return this.behavior ? this.behavior(frame, callback) : this.writable;
  }
  /** @param {number} index @param {Error|null} [error] */
  complete(index, error = null) { const callback = this.callbacks[index]; assert.equal(typeof callback, 'function'); callback(error); }
  end() { this.endCalls++; }
  destroy() { this.destroyCalls++; }
}


function deferred() {
  let resolve = /** @type {(value:Buffer|PromiseLike<Buffer>)=>void} */ (() => {});
  let reject = /** @type {(reason:unknown)=>void} */ (() => {});
  const promise = new Promise(/** @param {(value:Buffer|PromiseLike<Buffer>)=>void} yes */ (yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
/** @param {number} [count] */
async function flush(count = 20) { for (let i = 0; i < count; i++) await Promise.resolve(); }
/** @param {string} code */
function hasCode(code) { return /** @param {unknown} error */ error => error instanceof OrderedPacketSenderError && error.code === code; }
/** @param {FixtureOptions} [options] */
function fixture(options = {}) {
  const clock = options.clock ?? new FakeClock(); const socket = options.socket ?? new FakeSocket(); const connection = new AbortController();
  const state = { current: true, connected: true };
  /** @type {OrderedPacketSenderError[]} */ const failures = [];
  /** @type {Buffer[]} */ const encoded = [];
  const sender = createOrderedPacketSender({
    socket, clock, signal: connection.signal,
    isCurrent: options.isCurrent ?? (() => state.current),
    isConnected: options.isConnected ?? (() => state.connected),
    encode: body => { encoded.push(Buffer.from(body)); return options.encode ? options.encode(body) : Buffer.from(body); },
    onFailure: error => { failures.push(error); },
  });
  /** @param {Buffer} [body] @param {{controller?:AbortController,deadline?:number,commit?:(writeNow:()=>WriteAcceptance)=>unknown}} [request] */
  function send(body = Buffer.from([1]), request = {}) {
    return sender.enqueue(body, { signal: (request.controller ?? new AbortController()).signal, deadlineMonoMs: request.deadline ?? 1000, commit: request.commit ?? (writeNow => writeNow()) });
  }
  async function dispose() {
    sender.stop(); for (const callback of socket.callbacks) callback(); socket.emit('close'); await flush();
    assert.equal(sender.inspect().encodingCount, 0); assert.equal(sender.inspect().pendingWriteCount, 0); assert.equal(clock.pendingCount, 0);
    for (const event of ['drain', 'error', 'close']) assert.equal(socket.listenerCount(event), 0);
    assert.equal(socket.endCalls, 0); assert.equal(socket.destroyCalls, 0);
  }
  return { clock, socket, connection, state, failures, encoded, sender, send, dispose };
}
/** @param {ReturnType<typeof fixture>} f */
function assertEmpty(f) {
  const state = f.sender.inspect();
  for (const value of [state.queuedCount, state.queuedBytes, state.activeBodyBytes, state.preparedFrameBytes, state.encodingCount, state.pendingWriteCount, state.pendingWriteBytes]) assert.equal(value, 0);
}

test('最终writeNow拒绝签发未写入事实，伪造字段或复制收据不能自签', async t => {
  const f = fixture(); t.after(f.dispose);
  let rejected = /** @type {unknown} */ (null);
  await assert.rejects(f.send(Buffer.from([1]), { commit: writeNow => {
    f.state.connected = false;
    try { return writeNow(); } catch (error) { rejected = error; throw error; }
  } }), error => readOrderedWriteAttempt(error) === false && hasCode('notConnected')(error));
  assert.equal(readOrderedWriteAttempt(rejected), false); assert.equal(f.socket.writes.length, 0);
  assert.equal(readOrderedWriteAttempt({ writeAttempted: true }), null);
  f.state.connected = true;
  const accepted = await f.send(); assert.equal(readOrderedWriteAttempt(accepted), true);
  assert.equal(readOrderedWriteAttempt({ ...accepted }), null);
});

test('同一终止原因保留各请求实际写入事实，已写首项与未写排队项分别签发', async t => {
  const f = fixture(); t.after(f.dispose);
  const first = f.send(Buffer.from([1]), { commit: writeNow => { writeNow(); throw new Error('写后失败'); } }).catch(error => error);
  const second = f.send(Buffer.from([2])).catch(error => error);
  const [written, queued] = await Promise.all([first, second]);
  assert.equal(written.code, 'writeUncertain'); assert.equal(queued.code, 'writeUncertain');
  assert.notEqual(written, queued); assert.equal(readOrderedWriteAttempt(written), true); assert.equal(readOrderedWriteAttempt(queued), false);
  assert.equal(f.socket.writes.length, 1); f.socket.complete(0);
});

test('单队头编码遵守 FIFO，并在接收请求时复制包体', async t => {
  const head = deferred(); let call = 0;
  const f = fixture({ encode: body => ++call === 1 ? head.promise : Buffer.from(body) }); t.after(f.dispose);
  const original = Buffer.from([1, 2]); const first = f.send(original); original.fill(9);
  const second = f.send(Buffer.from([3])); const third = f.send(Buffer.from([4])); await flush();
  assert.deepEqual(f.encoded, [Buffer.from([1, 2])]); assert.equal(f.sender.inspect().encodingCount, 1);
  assert.equal(f.sender.inspect().activeBodyBytes, 2); assert.equal(f.sender.inspect().queuedCount, 2); assert.equal(f.socket.writes.length, 0);
  head.resolve(Buffer.from([10])); assert.equal((await first).status, 'accepted'); await second; await third;
  assert.deepEqual(f.socket.writes, [Buffer.from([10]), Buffer.from([3]), Buffer.from([4])]);
  assert.deepEqual(f.encoded, [Buffer.from([1, 2]), Buffer.from([3]), Buffer.from([4])]);
});

test('write(false) 已接受本帧，callback 不解除背压，drain 后仅提交下一帧', async t => {
  const f = fixture(); t.after(f.dispose); f.socket.writable = false;
  const first = f.send(Buffer.from([1])); const second = f.send(Buffer.from([2])); const accepted = await first;
  assert.equal(accepted.status, 'accepted'); assert.equal(accepted.backpressured, true); assert.ok(Object.isFrozen(accepted));
  await flush(); assert.equal(f.socket.writes.length, 1); assert.equal(f.encoded.length, 1);
  f.socket.complete(0); await flush(); assert.equal(f.socket.writes.length, 1);
  f.socket.writable = true; f.socket.emit('drain'); await second;
  assert.deepEqual(f.socket.writes, [Buffer.from([1]), Buffer.from([2])]);
});

test('write 内同步 drain 不留下永久背压，也不会重发当前帧', async t => {
  const f = fixture(); t.after(f.dispose);
  f.socket.behavior = () => { if (f.socket.writes.length === 1) { f.socket.emit('drain'); return false; } return true; };
  const results = await Promise.all([f.send(Buffer.from([1])), f.send(Buffer.from([2]))]);
  assert.equal(results[0].backpressured, true); assert.equal(f.sender.inspect().backpressured, false); assert.equal(f.socket.writes.length, 2);
});

test('接受回执不等待 native callback；收尾等待本机写资源回收', async t => {
  const f = fixture(); t.after(f.dispose); await f.send(Buffer.from([1, 2]));
  assert.equal(f.sender.inspect().pendingWriteCount, 1); assert.equal(f.sender.inspect().pendingWriteBytes, 2);
  f.sender.stop('finished'); let settled = false;
  const settlement = f.sender.settle(100).then(state => { settled = true; return state; });
  await flush(); assert.equal(settled, false); f.socket.complete(0); const result = await settlement;
  assert.equal(result.terminal?.reason, 'finished'); assertEmpty(f); f.socket.complete(0); assertEmpty(f);
});

test('native callback 可以同步完成且只回收本次写计数', async t => {
  const f = fixture(); t.after(f.dispose);
  f.socket.behavior = (_frame, callback) => { callback(); return true; };
  await f.send(); await flush(); assertEmpty(f);
});

test('pending 写数量达到 128 时暂停后续编码，callback 后继续', async t => {
  const f = fixture(); t.after(f.dispose);
  for (let i = 0; i < orderedSenderLimits.maxPendingWriteOperations; i++) await f.send(Buffer.from([i]));
  const next = f.send(Buffer.from([255])); await flush();
  assert.equal(f.socket.writes.length, 128); assert.equal(f.encoded.length, 128); assert.equal(f.sender.inspect().queuedCount, 1);
  f.socket.complete(0); await next; assert.equal(f.socket.writes.length, 129); assert.equal(f.sender.inspect().pendingWriteCount, 128);
});

test('pending 写字节预算保留已编码队头，资源回收后发送', async t => {
  const frame = Buffer.alloc(orderedSenderLimits.maxFrameBytes, 7); const f = fixture({ encode: () => frame }); t.after(f.dispose);
  await f.send(); const next = f.send(); await flush();
  assert.equal(f.sender.inspect().pendingWriteBytes, frame.length); assert.equal(f.sender.inspect().preparedFrameBytes, frame.length); assert.equal(f.socket.writes.length, 1);
  f.socket.complete(0); await next; assert.equal(f.socket.writes.length, 2); assert.equal(f.sender.inspect().pendingWriteBytes, frame.length);
});

test('排队数量包含在途编码，超额请求单独拒绝', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const first = f.send().catch(error => error); await flush();
  const queued = Array.from({ length: 127 }, () => f.send().catch(error => error));
  await assert.rejects(f.send(), hasCode('queueBudget'));
  assert.equal(f.sender.inspect().queuedCount, 127); assert.equal(f.failures.length, 0); assert.equal(f.sender.inspect().terminal, null);
  f.sender.stop(); head.resolve(Buffer.from([1]));
  for (const error of await Promise.all([first, ...queued])) assert.ok(hasCode('closed')(error)); await flush();
});

test('排队字节预算包含在途包体；取消排队请求释放预算', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const first = f.send(Buffer.alloc(orderedSenderLimits.maxBodyBytes)).catch(error => error); await flush();
  const controller = new AbortController();
  const second = f.send(Buffer.alloc(orderedSenderLimits.maxBodyBytes), { controller }).catch(error => error);
  const boundary = f.send(Buffer.alloc(2)).catch(error => error);
  assert.equal(f.sender.inspect().activeBodyBytes + f.sender.inspect().queuedBytes, orderedSenderLimits.maxQueuedBytes);
  await assert.rejects(f.send(), hasCode('queueBudget')); controller.abort(); assert.ok(hasCode('cancelled')(await second));
  const replacement = f.send(Buffer.alloc(3)).catch(error => error); assert.equal(f.sender.inspect().terminal, null);
  f.sender.stop(); head.resolve(Buffer.from([1])); await Promise.all([first, boundary, replacement]); await flush();
});

test('空包、超限包、非 Buffer 和 Proxy 包在排队前拒绝', async t => {
  const f = fixture(); t.after(f.dispose);
  const bodies = /** @type {Buffer[]} */ (/** @type {unknown} */ ([Buffer.alloc(0), Buffer.alloc(orderedSenderLimits.maxBodyBytes + 1), new Uint8Array([1]), new Proxy(Buffer.from([1]), {})]));
  for (const body of bodies) await assert.rejects(f.send(body), hasCode('invalidRequest'));
  assert.equal(f.socket.writes.length, 0); assert.equal(f.encoded.length, 0); assert.equal(f.failures.length, 0); assertEmpty(f);
});

test('编码异常终止发送器并拒绝所有未提交请求', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const first = assert.rejects(f.send(), hasCode('encoderFailed')); const next = assert.rejects(f.send(), hasCode('encoderFailed'));
  await flush(); head.reject(new Error('encoding failed')); await Promise.all([first, next]); await flush();
  assert.equal(f.failures.length, 1); assert.equal(f.sender.inspect().terminal?.status, 'failed'); assert.equal(f.socket.writes.length, 0);
  await assert.rejects(f.send(), hasCode('closed'));
});

test('空帧、超限帧、非 Buffer 和 Proxy 编码结果使发送器失败', async t => {
  const frames = /** @type {Buffer[]} */ (/** @type {unknown} */ ([Buffer.alloc(0), Buffer.alloc(orderedSenderLimits.maxFrameBytes + 1), 'frame', new Proxy(Buffer.from([1]), {})]));
  for (const frame of frames) {
    const f = fixture({ encode: () => frame }); t.after(f.dispose);
    await assert.rejects(f.send(), hasCode('invalidEncodedFrame')); assert.equal(f.socket.writes.length, 0); assert.equal(f.failures.length, 1);
  }
});

test('请求在编码期间取消，旧编码只清理，下一请求按序继续', async t => {
  const head = deferred(); let call = 0; const f = fixture({ encode: body => ++call === 1 ? head.promise : body }); t.after(f.dispose);
  const controller = new AbortController(); const cancelled = assert.rejects(f.send(Buffer.from([1]), { controller }), hasCode('cancelled'));
  const next = f.send(Buffer.from([2])); await flush(); controller.abort(); await cancelled;
  assert.equal(f.sender.inspect().encodingCount, 1); assert.equal(f.socket.writes.length, 0);
  head.resolve(Buffer.from([1])); await next; assert.deepEqual(f.socket.writes, [Buffer.from([2])]); assert.equal(f.failures.length, 0);
});

test('连接在编码期间取消，迟到编码不能提交，也不能恢复队列', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const first = assert.rejects(f.send(), hasCode('closed')); const next = assert.rejects(f.send(), hasCode('closed'));
  await flush(); f.connection.abort(); await Promise.all([first, next]);
  assert.equal(f.sender.inspect().terminal?.reason, 'cancelled'); assert.equal(f.sender.inspect().encodingCount, 1);
  head.resolve(Buffer.from([1])); await flush(); assert.equal(f.socket.writes.length, 0); assertEmpty(f);
});

test('编码后连接代次失效终止发送，排队包全部撤销', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const first = assert.rejects(f.send(), hasCode('closed')); const next = assert.rejects(f.send(), hasCode('closed'));
  await flush(); f.state.current = false; head.resolve(Buffer.from([1])); await Promise.all([first, next]);
  assert.equal(f.sender.inspect().terminal?.reason, 'staleConnection'); assert.equal(f.socket.writes.length, 0);
});

test('编码后 Socket 不可写只拒当前项，恢复连接后可发送新项', async t => {
  const head = deferred(); let call = 0; const f = fixture({ encode: body => ++call === 1 ? head.promise : body }); t.after(f.dispose);
  const first = assert.rejects(f.send(), hasCode('notConnected')); await flush(); f.state.connected = false; head.resolve(Buffer.from([1])); await first;
  assert.equal(f.sender.inspect().terminal, null); assert.equal(f.socket.writes.length, 0);
  f.state.connected = true; await f.send(Buffer.from([2])); assert.deepEqual(f.socket.writes, [Buffer.from([2])]);
});

test('绝对期限等号失效，延迟定时回调不能增加发送宽限', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const expired = assert.rejects(f.send(Buffer.from([1]), { deadline: 100 }), hasCode('expired')); await flush();
  f.clock.advanceTo(100, { deferCallbacks: true }); head.resolve(Buffer.from([1])); await expired;
  assert.equal(f.socket.writes.length, 0); assert.equal(f.sender.inspect().terminal, null);
});

test('背压期间取消或到期的排队包不进入编码，drain 后跳过它们', async t => {
  const f = fixture(); t.after(f.dispose); f.socket.writable = false; await f.send(); const controller = new AbortController();
  const cancelled = assert.rejects(f.send(Buffer.from([2]), { controller }), hasCode('cancelled'));
  const expired = assert.rejects(f.send(Buffer.from([3]), { deadline: 100 }), hasCode('expired')); const survivor = f.send(Buffer.from([4]));
  controller.abort(); f.clock.advanceTo(100); await Promise.all([cancelled, expired]);
  assert.equal(f.encoded.length, 1); assert.equal(f.sender.inspect().queuedCount, 1);
  f.socket.writable = true; f.socket.emit('drain'); await survivor; assert.deepEqual(f.socket.writes, [Buffer.from([1]), Buffer.from([4])]);
});

test('commit 到 writeNow 间重新核验请求、连接、代次与期限', async t => {
  for (const mode of ['request', 'connection', 'generation', 'connected', 'deadline']) {
    await t.test(mode, async st => {
      const f = fixture(); st.after(f.dispose); const controller = new AbortController();
      const code = mode === 'request' ? 'cancelled' : mode === 'connected' ? 'notConnected' : mode === 'deadline' ? 'expired' : 'closed';
      await assert.rejects(f.send(Buffer.from([1]), { controller, deadline: 100, commit: writeNow => {
        if (mode === 'request') controller.abort();
        if (mode === 'connection') f.connection.abort();
        if (mode === 'generation') f.state.current = false;
        if (mode === 'connected') f.state.connected = false;
        if (mode === 'deadline') f.clock.advanceTo(100, { deferCallbacks: true });
        return writeNow();
      } }), hasCode(code));
      assert.equal(f.socket.writes.length, 0);
    });
  }
});

test('最终资格端口同步推进时钟到期限后不得实际写入', async t => {
  let armed = false;
  const f = fixture({ isCurrent: () => { if (armed) f.clock.advanceTo(100, { deferCallbacks: true }); return true; } }); t.after(f.dispose);
  await assert.rejects(f.send(Buffer.from([1]), { deadline: 100, commit: writeNow => { armed = true; return writeNow(); } }), hasCode('expired'));
  assert.equal(f.socket.writes.length, 0);
});

test('无 writeNow 或写前异常只拒当前请求，发送器继续接受新请求', async t => {
  const f = fixture(); t.after(f.dispose);
  await assert.rejects(f.send(Buffer.from([1]), { commit: () => ({ status: 'rejected' }) }), hasCode('notCommitted'));
  await assert.rejects(f.send(Buffer.from([2]), { commit: () => { throw new Error('guard rejected'); } }), hasCode('commitRejected'));
  assert.equal(f.sender.inspect().terminal, null); assert.equal(f.failures.length, 0);
  const result = await f.send(Buffer.from([3]), { commit: writeNow => { writeNow(); return { receipt: 3 }; } });
  assert.deepEqual(result.commitResult, { receipt: 3 }); assert.deepEqual(f.socket.writes, [Buffer.from([3])]);
});

test('保存的 writeNow 在同步提交结束后失效', async t => {
  const f = fixture(); t.after(f.dispose);
  /** @type {()=>WriteAcceptance} */
  let saved = () => { throw new Error('未保存写入能力。'); };
  await f.send(Buffer.from([1]), { commit: writeNow => { saved = writeNow; return writeNow(); } });
  assert.throws(saved, hasCode('writeCapabilityExpired'));
  assert.equal(f.socket.writes.length, 1); assert.equal(f.sender.inspect().terminal, null);
});

test('异步 commit 在写前拒绝，迟到 continuation 不得调用 writeNow', async t => {
  const f = fixture(); t.after(f.dispose); /** @type {unknown} */ let lateError;
  await assert.rejects(f.send(Buffer.from([1]), { commit: async writeNow => {
    await Promise.resolve(); try { writeNow(); } catch (error) { lateError = error; }
  } }), hasCode('asynchronousCommit'));
  await flush(); assert.ok(hasCode('writeCapabilityExpired')(lateError));
  assert.equal(f.sender.inspect().terminal, null); await f.send(Buffer.from([2])); assert.deepEqual(f.socket.writes, [Buffer.from([2])]);
});

test('写后异常、重复调用和 thenable 回执均为未知效果，终止且不重放', async t => {
  for (const mode of ['throw', 'duplicate', 'thenable']) {
    await t.test(mode, async st => {
      const f = fixture(); st.after(f.dispose);
      const first = assert.rejects(f.send(Buffer.from([1]), { commit: writeNow => {
        writeNow();
        if (mode === 'throw') throw new Error('after write');
        if (mode === 'duplicate') { try { writeNow(); } catch {} return 'ignored duplicate'; }
        return Promise.resolve('receipt');
      } }), hasCode('writeUncertain'));
      const queued = assert.rejects(f.send(Buffer.from([2])), hasCode('writeUncertain')); await Promise.all([first, queued]);
      assert.equal(f.socket.writes.length, 1); assert.equal(f.failures.length, 1);
      assert.equal(f.sender.inspect().pendingWriteCount, 1); assert.equal(f.sender.inspect().terminal?.status, 'failed');
      f.socket.complete(0); await flush(); assertEmpty(f);
    });
  }
});

test('Socket.write 抛错与真实 close 保留 pending callback 事实，回调后才收尾', async t => {
  const f = fixture(); t.after(f.dispose); f.socket.behavior = () => { throw new Error('native write threw'); };
  await assert.rejects(f.send(Buffer.from([1, 2])), hasCode('writeUncertain'));
  assert.equal(f.sender.inspect().pendingWriteCount, 1); assert.equal(f.sender.inspect().pendingWriteBytes, 2);
  let settled = false; const settlement = f.sender.settle(100).then(() => { settled = true; }); await flush(); assert.equal(settled, false);
  f.socket.emit('close'); await flush(); assert.equal(settled, false); assert.equal(f.sender.inspect().pendingWriteCount, 1); f.socket.complete(0); await settlement; assert.equal(f.sender.inspect().socketClosed, true); assertEmpty(f);
});

test('native write callback 错误终止后续发送，接受过的帧不重发', async t => {
  const f = fixture(); t.after(f.dispose); f.socket.writable = false;
  const accepted = await f.send(); const next = assert.rejects(f.send(Buffer.from([2])), hasCode('socketWriteFailed'));
  f.socket.complete(0, new Error('native callback failed')); await next;
  assert.equal(accepted.status, 'accepted'); assert.equal(f.socket.writes.length, 1); assert.equal(f.failures.length, 1); assert.equal(f.sender.inspect().pendingWriteCount, 0);
  f.socket.emit('drain'); await flush(); assert.equal(f.socket.writes.length, 1);
});

test('Socket error 撤销后续请求，真实 close 后仍等待本机写回调', async t => {
  const f = fixture(); t.after(f.dispose); f.socket.writable = false; await f.send();
  const queued = assert.rejects(f.send(), hasCode('socketWriteFailed')); f.socket.emit('error', new Error('socket failed')); await queued;
  assert.equal(f.sender.inspect().pendingWriteCount, 1); assert.equal(f.failures.length, 1);
  const settlement = f.sender.settle(100); f.socket.emit('close'); assert.equal(f.sender.inspect().pendingWriteCount, 1); f.socket.complete(0); await settlement; assertEmpty(f);
});

test('编码中真实 close 立即撤销请求，收尾仍等待迟到编码', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const closed = assert.rejects(f.send(), hasCode('closed')); await flush(); f.socket.emit('close'); await closed;
  assert.equal(f.sender.inspect().socketClosed, true); assert.equal(f.sender.inspect().encodingCount, 1);
  let finished = false; const settlement = f.sender.settle(100).then(() => { finished = true; }); await flush(); assert.equal(finished, false);
  head.resolve(Buffer.from([1])); await settlement; assert.equal(f.socket.writes.length, 0); assertEmpty(f);
});

test('stop 与 settle 可重复；首次清理期限及终态不会被后续调用替换', async t => {
  const f = fixture(); t.after(f.dispose); assert.throws(() => f.sender.settle(100), hasCode('senderStillOpen'));
  await f.send(); const terminal = f.sender.stop('original'); assert.equal(f.sender.stop('replacement'), terminal);
  const first = f.sender.settle(100); assert.equal(f.sender.settle(1000), first);
  const rejected = assert.rejects(first, hasCode('sendSettleTimeout')); f.clock.advanceTo(100); await rejected;
  assert.equal(f.sender.inspect().terminal?.reason, 'original'); assert.equal(f.sender.inspect().pendingWriteCount, 1);
  f.socket.complete(0); await flush(); assertEmpty(f); await assert.rejects(f.send(), hasCode('closed'));
});

test('收尾编码超时保留在途事实，迟到编码只回收且不发送', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose);
  const rejected = assert.rejects(f.send(Buffer.from([1, 2])), hasCode('closed')); await flush(); f.sender.stop(); await rejected;
  const settlement = assert.rejects(f.sender.settle(100), hasCode('sendSettleTimeout')); f.clock.advanceTo(100); await settlement;
  assert.equal(f.sender.inspect().encodingCount, 1); assert.equal(f.sender.inspect().activeBodyBytes, 2);
  head.resolve(Buffer.from([1, 2])); await flush(); assertEmpty(f); assert.equal(f.socket.writes.length, 0);
});

test('格式在编码期间修订，旧帧作废并按原 FIFO 重编码，commit 仅消费一次', async t => {
  /** @type {ReturnType<typeof deferred>[]} */ const jobs = [];
  const f = fixture({ encode: () => { const job = deferred(); jobs.push(job); return job.promise; } }); t.after(f.dispose);
  let commits = 0;
  const first = f.send(Buffer.from([1]), { commit: writeNow => { commits++; return writeNow(); } });
  const next = f.send(Buffer.from([2])); await flush();
  assert.equal(f.sender.reviseFormat(() => true), true); jobs[0].resolve(Buffer.from([90])); await flush();
  assert.equal(jobs.length, 2); assert.equal(commits, 0); assert.equal(f.socket.writes.length, 0);
  jobs[1].resolve(Buffer.from([91])); await first; await flush();
  assert.equal(jobs.length, 3); jobs[2].resolve(Buffer.from([92])); await next;
  assert.equal(commits, 1); assert.equal(f.sender.inspect().formatRevision, 1);
  assert.deepEqual(f.socket.writes, [Buffer.from([91]), Buffer.from([92])]);
});

test('格式在容量等待期间修订，准备好的旧帧被重编码', async t => {
  let revision = 0; const frame = () => Buffer.alloc(orderedSenderLimits.maxFrameBytes, revision); const f = fixture({ encode: frame }); t.after(f.dispose);
  await f.send(); const next = f.send(); await flush();
  assert.equal(f.sender.inspect().preparedFrameBytes, orderedSenderLimits.maxFrameBytes);
  f.sender.reviseFormat(() => { revision = 1; return true; }); f.socket.complete(0); await next;
  assert.equal(f.encoded.length, 3); assert.equal(f.socket.writes[1][0], 1); assert.equal(f.socket.writes.length, 2);
});

test('格式重编码沿用原期限，到期后不再编码或消费 commit', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise }); t.after(f.dispose); let commits = 0;
  const expired = assert.rejects(f.send(Buffer.from([1]), { deadline: 100, commit: writeNow => { commits++; return writeNow(); } }), hasCode('expired'));
  await flush(); f.sender.reviseFormat(() => true); f.clock.advanceTo(100); await expired;
  head.resolve(Buffer.from([1])); await flush(); assert.equal(f.encoded.length, 1); assert.equal(commits, 0); assert.equal(f.socket.writes.length, 0);
});

test('连续格式修订超过 8 次重编码预算后失败，不提交旧帧', async t => {
  /** @type {ReturnType<typeof deferred>[]} */ const jobs = [];
  const f = fixture({ encode: () => { const job = deferred(); jobs.push(job); return job.promise; } }); t.after(f.dispose);
  const failed = assert.rejects(f.send(), hasCode('formatChangeBudget')); await flush();
  for (let i = 0; i <= orderedSenderLimits.maxFormatRetries; i++) {
    assert.equal(jobs.length, i + 1); f.sender.reviseFormat(() => true); jobs[i].resolve(Buffer.from([i])); await flush();
  }
  await failed; assert.equal(f.socket.writes.length, 0); assert.equal(f.failures.length, 1);
});

test('commit 内或最终资格端口同步重入格式修订，旧帧不能实际写入', async t => {
  for (const mode of ['commit', 'qualification']) {
    await t.test(mode, async st => {
      let armed = false;
      const f = fixture({ isCurrent: () => {
        if (armed) { armed = false; f.sender.reviseFormat(() => true); }
        return true;
      } }); st.after(f.dispose);
      await assert.rejects(f.send(Buffer.from([1]), { commit: writeNow => {
        if (mode === 'commit') f.sender.reviseFormat(() => true);
        else armed = true;
        return writeNow();
      } }), hasCode('formatChangedBeforeWrite'));
      assert.equal(f.socket.writes.length, 0); assert.equal(f.sender.inspect().terminal, null);
      await f.send(Buffer.from([2])); assert.deepEqual(f.socket.writes, [Buffer.from([2])]);
    });
  }
});

test('异步格式应用不能成为有效修订，终态后不再执行格式端口', async t => {
  const f = fixture(); t.after(f.dispose);
  const asynchronous = /** @type {()=>boolean} */ (/** @type {unknown} */ (() => Promise.resolve(true)));
  assert.equal(f.sender.reviseFormat(asynchronous), false);
  assert.equal(f.sender.inspect().terminal?.status, 'failed'); assert.equal(f.failures[0].code, 'formatUpdateFailed');
  let applied = false; assert.equal(f.sender.reviseFormat(() => { applied = true; return true; }), false); assert.equal(applied, false);
});

test('commit 返回对象的 then getter 不能复用刚结束的写入能力', async t => {
  for (const alreadyWritten of [false, true]) {
    await t.test(String(alreadyWritten), async st => {
      const f = fixture(); st.after(f.dispose); /** @type {unknown} */ let lateError;
      const pending = f.send(Buffer.from([1]), { commit: writeNow => {
        if (alreadyWritten) writeNow();
        return Object.defineProperty({}, 'then', { get() { try { writeNow(); } catch (error) { lateError = error; } return undefined; } });
      } });
      if (alreadyWritten) assert.equal((await pending).status, 'accepted');
      else await assert.rejects(pending, hasCode('notCommitted'));
      assert.ok(hasCode('writeCapabilityExpired')(lateError));
      assert.equal(f.socket.writes.length, alreadyWritten ? 1 : 0); assert.equal(f.sender.inspect().terminal, null);
    });
  }
});

class ThrowingCancelClock extends FakeClock {
  constructor() { super(); this.throwNextCancel = true; }
  /** @param {number} deadline @param {()=>void} callback */
  scheduleAt(deadline, callback) {
    const cancel = super.scheduleAt(deadline, callback);
    return () => { cancel(); if (this.throwNextCancel) { this.throwNextCancel = false; throw new Error('timer cleanup failed'); } };
  }
}

test('取消计时器抛错仍结算请求并保留清理失败，settle 不报告成功', async t => {
  const clock = new ThrowingCancelClock(); const f = fixture({ clock }); t.after(f.dispose);
  await assert.rejects(f.send(), hasCode('writeUncertain'));
  assert.equal(f.sender.inspect().cleanupErrorCount, 1); assert.equal(f.socket.writes.length, 1);
  assert.equal(f.sender.inspect().pendingWriteCount, 1); assert.equal(f.sender.inspect().terminal?.status, 'failed');
  f.socket.complete(0); await flush(); await assert.rejects(f.sender.settle(100), hasCode('sendCleanupFailed'));
  assertEmpty(f); assert.equal(clock.pendingCount, 0);
});

test('拒绝请求时清理端口抛错不遗留悬空 Promise，也撤销其余排队请求', async t => {
  const clock = new ThrowingCancelClock(); const head = deferred(); const f = fixture({ clock, encode: () => head.promise }); t.after(f.dispose);
  const controller = new AbortController();
  const first = assert.rejects(f.send(Buffer.from([1]), { controller }), hasCode('cancelled'));
  const next = assert.rejects(f.send(Buffer.from([2])), hasCode('requestCleanupFailed'));
  await flush(); controller.abort(); await Promise.all([first, next]);
  head.resolve(Buffer.from([1])); await flush();
  assert.equal(f.socket.writes.length, 0); assert.equal(f.sender.inspect().cleanupErrorCount, 1);
  await assert.rejects(f.sender.settle(100), hasCode('sendCleanupFailed'));
});

test('两发送器的队列、背压、连接取消和写计数互相隔离', async t => {
  const first = fixture(); const second = fixture(); t.after(first.dispose); t.after(second.dispose);
  first.socket.writable = false; await first.send(Buffer.from([1]));
  const rejected = assert.rejects(first.send(Buffer.from([2])), hasCode('closed'));
  await second.send(Buffer.from([3])); first.connection.abort(); await rejected;
  assert.equal(second.sender.inspect().terminal, null); assert.equal(second.sender.inspect().backpressured, false);
  await second.send(Buffer.from([4]));
  assert.deepEqual(first.socket.writes, [Buffer.from([1])]); assert.deepEqual(second.socket.writes, [Buffer.from([3]), Buffer.from([4])]);
});

/** @param {ReturnType<typeof fixture>} transport */
function guardFixture(transport) {
  const clock = transport.clock;
  /** @type {SessionSnapshot} */ let snapshot = { sessionRef: 'session', epoch: 1, dimensionEpoch: 1, executionGeneration: 1, state: 'ready', gameVersion: '1.21.1', dimensionRef: 'dimension', isolated: false };
  const state = { revision: 1, uncertain: 0 };
  /** @type {(()=>WriteAcceptance)|null} */ let activeWrite = null;
  /** @type {string[]} */ const order = [];
  const factory = createContextFactory({ sessionRef: 'session', botRef: 'bot', clock, getSnapshot: () => snapshot, permissions: ['interact'], cleanupTimeoutMs: 100,
    settleExecution: async () => true, advanceExecution: () => { snapshot = { ...snapshot, executionGeneration: snapshot.executionGeneration + 1 }; }, isolate: () => { snapshot = { ...snapshot, isolated: true }; } });
  const arbiter = createControlArbiter({ clock, getSnapshot: () => snapshot, validateContext: factory.validate, writeFrame: () => {}, settleOwner: async () => ({ settled: true }), isolate: () => {}, maxInputDurationMs: 1000, cleanupTimeoutMs: 100 });
  const guard = createSendGuard({ clock, sessionRef: 'session',
    validateContext: context => { order.push('context'); return factory.validate(context); },
    validateLease: (lease, context, resources) => { order.push('lease'); return arbiter.controlPort.validateLease(/** @type {ControlLease} */ (lease), context, /** @type {readonly ControlResource[]} */ (resources)); },
    validateEffect: intent => { order.push('effect'); return intent.expectedRevision === state.revision ? { valid: true } : { valid: false, reason: 'changedObservation' }; },
    checkMovement: () => ({ valid: true }), validateClaim: () => ({ valid: true }),
    writer: () => { order.push('writer'); assert.ok(activeWrite); return activeWrite(); },
    onUncertainEffect: () => { state.uncertain++; },
  });
  const context = factory.beginOperation({ botRef: 'bot', permissions: ['interact'] }, 1000);
  const acquired = arbiter.controlPort.acquire(['hand'], context);
  assert.equal(acquired.status, 'granted'); if (acquired.status !== 'granted') throw new Error('未获取租约。');
  const lease = acquired.lease; const intent = guard.issuerPort.issueIntent({ kind: 'interact', targetRef: 'target', expectedRevision: 1 }, context);
  /** @param {()=>WriteAcceptance} writeNow */
  function commit(writeNow) { activeWrite = writeNow; try { return guard.sendPort.commit(intent, context, lease); } finally { activeWrite = null; } }
  function dispose() { arbiter.dispose(); factory.dispose(); }
  return { factory, arbiter, guard, context, lease, intent, state, order, commit, dispose,
    advance: () => { snapshot = { ...snapshot, executionGeneration: snapshot.executionGeneration + 1 }; } };
}

test('异步编码后通过同步 SendGuard 最终验证与 writer，没有微任务插入提交', async t => {
  const head = deferred(); const f = fixture({ encode: () => head.promise });
  const g = guardFixture(f); t.after(async () => { g.dispose(); await f.dispose(); }); g.order.length = 0;
  f.socket.behavior = () => { g.order.push('socket'); queueMicrotask(() => g.order.push('microtask')); return true; };
  const result = f.send(Buffer.from([1]), { deadline: g.context.deadlineMonoMs, commit: g.commit });
  await flush(); assert.equal(f.socket.writes.length, 0); head.resolve(Buffer.from([1]));
  const accepted = await result;
  assert.equal(accepted.status, 'accepted'); assert.deepEqual(accepted.commitResult, { status: 'accepted', reason: 'submitted' });
  assert.deepEqual(g.order.slice(-5), ['context', 'lease', 'writer', 'socket', 'microtask']);
  assert.equal(g.guard.sendPort.commit(g.intent, g.context, g.lease).status, 'rejected'); assert.equal(f.socket.writes.length, 1); assert.equal(g.state.uncertain, 0);
});

test('SendGuard 在编码后拒绝执行代次、取消、租约与目标变化，零 Socket 写入', async t => {
  for (const mode of ['generation', 'cancel', 'lease', 'observation']) {
    await t.test(mode, async st => {
      const head = deferred(); const f = fixture({ encode: () => head.promise });
      const g = guardFixture(f); st.after(async () => { g.dispose(); await f.dispose(); });
      const rejected = assert.rejects(f.send(Buffer.from([1]), { deadline: g.context.deadlineMonoMs, commit: g.commit }), hasCode('notCommitted'));
      await flush();
      if (mode === 'generation') g.advance();
      if (mode === 'cancel') g.factory.cancel(g.context.operationRef, 'cancel');
      if (mode === 'lease') g.arbiter.controlPort.release(g.lease, g.context);
      if (mode === 'observation') g.state.revision++;
      head.resolve(Buffer.from([1])); await rejected;
      assert.equal(f.socket.writes.length, 0); assert.equal(g.state.uncertain, 0); assert.equal(f.sender.inspect().terminal, null);
    });
  }
});

test('SendGuard 接入时 Socket 写异常同时使效果未知与发送失败，intent 不再消费', async t => {
  const f = fixture(); const g = guardFixture(f); t.after(async () => { g.dispose(); await f.dispose(); });
  f.socket.behavior = () => { throw new Error('socket write failed'); };
  await assert.rejects(f.send(Buffer.from([1]), { commit: g.commit }), hasCode('writeUncertain'));
  assert.equal(g.state.uncertain, 1); assert.equal(f.failures.length, 1); assert.equal(f.socket.writes.length, 1);
  assert.equal(g.guard.sendPort.commit(g.intent, g.context, g.lease).status, 'rejected');
  assert.equal(f.socket.writes.length, 1); assert.equal(f.sender.inspect().pendingWriteCount, 1);
});

test('Socket.write 内同步取消请求属于已尝试写入，返回未知效果且不重放', async t => {
  const f = fixture(); t.after(f.dispose); const controller = new AbortController();
  f.socket.behavior = () => { controller.abort(); return true; };
  await assert.rejects(f.send(Buffer.from([1]), { controller }), hasCode('writeUncertain'));
  assert.equal(f.socket.writes.length, 1); assert.equal(f.failures.length, 1);
  assert.equal(f.sender.inspect().pendingWriteCount, 1); assert.equal(f.sender.inspect().terminal?.status, 'failed');
  f.socket.complete(0); await flush(); assertEmpty(f);
});

test('输入与编码 Buffer 的 own length getter 不触发，不影响原生字节快照', async t => {
  const body = Buffer.from([1, 2]); const frame = Buffer.from([3, 4]); let reads = 0;
  Object.defineProperty(body, 'length', { get() { reads++; throw new Error('body length getter'); } });
  Object.defineProperty(frame, 'length', { get() { reads++; throw new Error('frame length getter'); } });
  const f = fixture({ encode: () => frame }); t.after(f.dispose);
  await f.send(body); assert.equal(reads, 0);
  assert.deepEqual(f.encoded, [Buffer.from([1, 2])]); assert.deepEqual(f.socket.writes, [Buffer.from([3, 4])]);
});

test('容量等待中的编码帧使用私有快照，编码端口后来修改原 Buffer 不改变写入', async t => {
  const frame = Buffer.alloc(orderedSenderLimits.maxFrameBytes, 7);
  const f = fixture({ encode: () => frame }); t.after(f.dispose);
  await f.send(); const second = f.send(); await flush();
  assert.equal(f.sender.inspect().preparedFrameBytes, frame.length); frame.fill(9);
  f.socket.complete(0); await second;
  assert.equal(f.socket.writes[1][0], 7); assert.equal(f.socket.writes[1].at(-1), 7);
});

test('实际 write 端口在构造时固定，提交时新增 getter 不越过最终资格', async t => {
  const f = fixture(); t.after(f.dispose); let reads = 0;
  Object.defineProperty(f.socket, 'write', { get() { reads++; f.sender.stop('getter'); return () => true; } });
  await f.send(); assert.equal(reads, 0); assert.equal(f.socket.writes.length, 1);
});

test('格式 apply 同步重入 writeNow 时旧帧已失效，不能在应用期间提交', async t => {
  const f = fixture(); t.after(f.dispose); /** @type {unknown} */ let rejected;
  await assert.rejects(f.send(Buffer.from([1]), { commit: writeNow => {
    f.sender.reviseFormat(() => { try { writeNow(); } catch (error) { rejected = error; } return true; });
    return 'not written';
  } }), hasCode('formatChangedBeforeWrite'));
  assert.ok(hasCode('formatChangedBeforeWrite')(rejected)); assert.equal(f.socket.writes.length, 0);
});

test('settle 定时器安装期间同步写回调不能在取得失败的取消端口前报告成功', async t => {
  for (const mode of ['throw', 'asyncReject']) {
    await t.test(mode, async st => {
      const clock = new FakeClock(); const schedule = clock.scheduleAt.bind(clock); let armed = false;
      clock.scheduleAt = (deadline, callback) => {
        const cancel = schedule(deadline, callback);
        if (!armed) return cancel;
        armed = false; f.socket.complete(0);
        return () => {
          cancel();
          if (mode === 'throw') throw new Error('settlement timer cleanup failed');
          return Promise.reject(new Error('settlement timer asynchronous cleanup rejected'));
        };
      };
      const f = fixture({ clock }); st.after(f.dispose); await f.send(); f.sender.stop(); armed = true;
      await assert.rejects(f.sender.settle(100), hasCode('sendCleanupFailed')); await flush();
      assert.equal(f.sender.inspect().cleanupErrorCount, 1); assertEmpty(f); assert.equal(clock.pendingCount, 0);
    });
  }
});

test('异步清理的拒绝被吸收并记录，不能悬空请求或报告收尾成功', async t => {
  const clock = new FakeClock(); const schedule = clock.scheduleAt.bind(clock); let first = true;
  clock.scheduleAt = (deadline, callback) => {
    const cancel = schedule(deadline, callback);
    return () => {
      cancel(); if (first) { first = false; return Promise.reject(new Error('asynchronous cleanup rejected')); }
    };
  };
  const f = fixture({ clock }); t.after(f.dispose);
  await assert.rejects(f.send(), hasCode('writeUncertain')); await flush();
  assert.equal(f.sender.inspect().cleanupErrorCount, 1); assert.equal(f.socket.writes.length, 1);
  f.socket.complete(0); await flush(); await assert.rejects(f.sender.settle(100), hasCode('sendCleanupFailed')); assertEmpty(f);
});

test('settle 取消计时器时同步推进到清理期限，空计数也不能报告及时收尾', async t => {
  const clock = new FakeClock(); const schedule = clock.scheduleAt.bind(clock); let settling = false;
  clock.scheduleAt = (deadline, callback) => {
    const cancel = schedule(deadline, callback);
    if (!settling) return cancel;
    return () => { cancel(); clock.advanceTo(deadline, { deferCallbacks: true }); };
  };
  const f = fixture({ clock }); t.after(f.dispose);
  await f.send(); f.sender.stop(); settling = true;
  const expired = assert.rejects(f.sender.settle(100), hasCode('sendSettleTimeout'));
  assert.equal(f.sender.inspect().pendingWriteCount, 1);
  f.socket.complete(0); await expired;
  assert.equal(f.sender.inspect().cleanupErrorCount, 0); assertEmpty(f); assert.equal(clock.nowMonoMs(), 100);
});

test('构造时 Socket 注册 close 后同步关闭，连接取消监听不会在终态后重加', async t => {
  class ReentrantCloseSocket extends FakeSocket {
    /** @param {string|symbol} event @param {(...args:any[])=>void} listener */
    on(event, listener) {
      super.on(event, listener);
      if (event === 'close') this.emit('close');
      return this;
    }
  }
  const socket = new ReentrantCloseSocket(); const clock = new FakeClock(); const connection = new AbortController();
  const sender = createOrderedPacketSender({
    socket, clock, signal: connection.signal, isCurrent: () => true, isConnected: () => true,
    encode: body => Buffer.from(body), onFailure: error => { throw error; },
  });
  t.after(() => { sender.stop(); assert.equal(clock.pendingCount, 0); });
  assert.equal(sender.inspect().socketClosed, true);
  assert.equal(sender.inspect().terminal?.reason, 'socketClosed');
  assert.equal(getEventListeners(connection.signal, 'abort').length, 0);
  const settled = await sender.settle(100);
  assert.equal(settled.terminal?.reason, 'socketClosed');
  for (const event of ['drain', 'error', 'close']) assert.equal(socket.listenerCount(event), 0);
  connection.abort(); await flush();
  assert.equal(getEventListeners(connection.signal, 'abort').length, 0);
  assert.equal(sender.inspect().terminal?.reason, 'socketClosed');
  await assert.rejects(sender.enqueue(Buffer.from([1]), { signal: new AbortController().signal, deadlineMonoMs: 100, commit: writeNow => writeNow() }), hasCode('closed'));
  assert.equal(socket.writes.length, 0); assert.equal(socket.endCalls, 0); assert.equal(socket.destroyCalls, 0);
});

test('收尾读取时钟重入最后写回调，外层无效时刻或异常不能被提前成功覆盖', async t => {
  for (const mode of ['NaN', 'throw', 'backward']) {
    await t.test(mode, async st => {
      const clock = new FakeClock(10); const read = clock.nowMonoMs.bind(clock); let armed = false;
      const f = fixture({ clock }); st.after(f.dispose); await f.send(); await flush(); f.sender.stop();
      clock.nowMonoMs = () => {
        if (!armed) return read();
        armed = false; f.socket.complete(0);
        if (mode === 'throw') throw new Error('clock failed after final write callback');
        return mode === 'NaN' ? NaN : 5;
      };
      armed = true;
      await assert.rejects(f.sender.settle(100), hasCode('settleClockFailed'));
      assertEmpty(f); assert.equal(clock.pendingCount, 0);
    });
  }
});

test('收尾时钟同步交回最后写回调后，以当前有效时刻和最新计数完成收尾', async t => {
  const clock = new FakeClock(10); const read = clock.nowMonoMs.bind(clock); let armed = false;
  const f = fixture({ clock }); t.after(f.dispose); await f.send(); await flush(); f.sender.stop();
  clock.nowMonoMs = () => { if (armed) { armed = false; f.socket.complete(0); } return read(); };
  armed = true;
  const settled = await f.sender.settle(100);
  assert.equal(settled.terminal?.status, 'closed'); assert.equal(settled.pendingWriteCount, 0);
  assert.equal(settled.cleanupErrorCount, 0); assert.equal(f.socket.writes.length, 1); assertEmpty(f);
});

test('detach.off 重入收尾后抛错，嵌套检查不能覆盖真实监听清理失败', async t => {
  let armed = false;
  class ReentrantDetachSocket extends FakeSocket {
    /** @param {string|symbol} event @param {(...args:any[])=>void} listener */
    off(event, listener) {
      super.off(event, listener);
      if (event === 'drain' && armed) {
        armed = false; this.emit('close'); throw new Error('listener detach failed after reentry');
      }
      return this;
    }
  }
  const socket = new ReentrantDetachSocket(); const f = fixture({ socket }); t.after(f.dispose);
  await f.send(); await flush(); f.sender.stop();
  const rejected = assert.rejects(f.sender.settle(100), hasCode('sendCleanupFailed'));
  armed = true; socket.complete(0); await rejected;
  assert.equal(f.sender.inspect().cleanupErrorCount, 1); assert.equal(f.sender.inspect().socketClosed, true); assertEmpty(f);
});
