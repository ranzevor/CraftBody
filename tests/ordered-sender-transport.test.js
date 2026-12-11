import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { createServer, Socket } from 'node:net';
import { createFrameTransport, frameTransportLimits } from '../src/adapters/minecraft/frameTransport.js';
import { createOrderedPacketSender, OrderedPacketSenderError } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createSocketConnector } from '../src/adapters/minecraft/socketConnector.js';
import { createMonotonicClock } from '../src/sessions/clock.js';

/** @typedef {ReturnType<typeof createMonotonicClock>} Clock */
/** @typedef {ReturnType<typeof createFrameTransport>} Transport */
/** @typedef {ReturnType<typeof createOrderedPacketSender>} Sender */
/** @typedef {ReturnType<typeof createSocketConnector>} Connector */
/** @typedef {{count:number,resolve:()=>void,reject:(error:unknown)=>void}} PacketWaiter */

/** @template T */
function deferred() {
  /** @type {(value:T|PromiseLike<T>)=>void} */ let resolve = () => {};
  /** @type {(error:unknown)=>void} */ let reject = () => {};
  const promise = new Promise(/** @param {(value:T|PromiseLike<T>)=>void} done */ (done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}

/** @template T @param {Promise<T>} promise @param {Clock} clock @param {string} operation @param {number} [timeoutMs] @returns {Promise<T>} */
function bounded(promise, clock, operation, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let finished = false;
    let cancelTimer = () => {};
    /** @param {unknown|null} error @param {T} [value] */
    function finish(error, value) {
      if (finished) return;
      finished = true; cancelTimer();
      error === null ? resolve(/** @type {T} */(value)) : reject(error);
    }
    try { cancelTimer = clock.scheduleAt(clock.nowMonoMs() + timeoutMs, () => finish(new Error(operation + '超过测试期限。'))); }
    catch (error) { finish(error); }
    promise.then(value => finish(null, value), error => finish(error));
  });
}

/** @param {number} identity @param {number} size */
function body(identity, size) {
  const bytes = randomBytes(size);
  bytes.writeUInt32BE(identity, 0);
  return bytes;
}

/** @param {(number|null)[]} modes */
async function localServer(modes) {
  const clock = createMonotonicClock();
  /** @type {ReturnType<typeof serverPeer>[]} */ const peers = [];
  /** @type {Error[]} */ const errors = [];
  /** @type {ReturnType<typeof deferred<ReturnType<typeof serverPeer>>>[]} */
  const arrivals = modes.map(() => deferred());
  const server = createServer(socket => {
    const index = peers.length;
    if (index >= modes.length) { socket.destroy(); errors.push(new Error('出现额外本机连接。')); return; }
    const peer = serverPeer(socket, modes[index], clock);
    peers.push(peer); arrivals[index].resolve(peer);
  });
  server.on('error', error => { errors.push(error); });
  const listening = deferred();
  const onListenError = /** @param {Error} error */ error => listening.reject(error);
  server.once('error', onListenError);
  try { server.listen(0, '127.0.0.1', () => { server.off('error', onListenError); listening.resolve(undefined); }); await bounded(listening.promise, clock, '本机监听'); }
  catch (error) { server.close(); clock.dispose(); throw error; }
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  if (!address || typeof address === 'string') throw new Error('本机端点不存在。');
  let closing = /** @type {Promise<void>|null} */(null);
  async function close() {
    if (closing) return closing;
    closing = (async () => {
      const closed = new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      for (const peer of peers) { peer.socket.destroy(); peer.transport.cancel('fixtureCleanup'); }
      try {
        await bounded(closed, clock, '服务端关闭', 2000);
        for (const peer of peers) {
          await bounded(peer.closed, clock, '服务端Socket关闭', 2000);
          await bounded(peer.transport.idle(), clock, '服务端帧处理收尾', 2000);
          await peer.transport.waitForNativeJobs(clock.nowMonoMs() + 2000);
        }
      } finally { clock.dispose(); }
    })();
    return closing;
  }
  return { port: address.port, peers, errors, clock, close,
    /** @param {number} index */ waitForPeer: index => bounded(arrivals[index].promise, clock, '服务端接入') };
}

/** @param {Socket} socket @param {number|null} mode @param {Clock} clock */
function serverPeer(socket, mode, clock) {
  /** @type {Buffer[]} */ const packets = [];
  /** @type {Buffer[]} */ const received = [];
  /** @type {unknown[]} */ const errors = [];
  /** @type {Set<PacketWaiter>} */ const waiters = new Set();
  const closed = deferred();
  let ended = false;
  const transport = createFrameTransport({ clock, compressionThreshold: mode, packetTimeoutMs: 5000,
    onPacket: bytes => {
      packets.push(Buffer.from(bytes));
      for (const waiter of [...waiters]) if (packets.length >= waiter.count) { waiters.delete(waiter); waiter.resolve(); }
    }, onError: error => errors.push(error),
  });
  socket.on('data', chunk => { received.push(Buffer.from(chunk)); transport.decode(chunk); });
  socket.on('end', () => { ended = true; transport.endInput(); });
  socket.on('error', error => errors.push(error));
  socket.once('close', () => {
    for (const waiter of waiters) waiter.reject(new Error('连接关闭前未收到指定数量的包。'));
    waiters.clear(); if (!ended) transport.cancel('peerClosed'); closed.resolve(undefined);
  });
  /** @param {number} count */
  function waitForPackets(count) {
    if (packets.length >= count) return Promise.resolve();
    const promise = new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { waiters.add({ count, resolve, reject }); });
    return bounded(promise, clock, '服务端包交付');
  }
  return { socket, transport, packets, received, errors, closed: closed.promise, waitForPackets };
}

/** @param {number} port @param {number|null} mode @param {string} identity */
async function localClient(port, mode, identity) {
  const clock = createMonotonicClock();
  const controller = new AbortController();
  const socketOptions = { allowHalfOpen: false, highWaterMark: 1 };
  const socket = new Socket(socketOptions);
  assert.equal(socket.writableHighWaterMark, 1);
  const connected = deferred(); const socketClosed = deferred();
  /** @type {unknown[]} */ const failures = [];
  /** @type {Buffer[]} */ const writes = [];
  /** @type {number[]} */ const callbacks = [];
  let falseWrites = 0;
  const backpressure = deferred();
  /** @type {((bytes:Buffer)=>void)|null} */ let onEncode = null;
  socket.once('connect', () => connected.resolve(undefined));
  socket.once('close', () => { socketClosed.resolve(undefined); connected.reject(new Error('连接建立前Socket已关闭。')); });
  socket.on('error', error => { failures.push(error); connected.reject(error); });
  const transport = createFrameTransport({ clock, compressionThreshold: mode, packetTimeoutMs: 5000,
    onPacket: () => assert.fail('客户端夹具不接收服务端数据。'), onError: error => failures.push(error),
  });
  const context = { contextRef: identity + ':tcp', sessionRef: identity, clock, signal: controller.signal, deadlineMonoMs: clock.nowMonoMs() + 5000 };
  const connector = createSocketConnector({ context, host: '127.0.0.1', port, cleanupTimeoutMs: 2000, isCurrent: () => true,
    createSocket: () => socket, onFailure: (reason, error) => failures.push({reason, error}),
  });
  const sender = createOrderedPacketSender({ clock, signal: controller.signal,
    socket: {
      on: (event, listener) => socket.on(event, listener), off: (event, listener) => socket.off(event, listener),
      write: (bytes, callback) => {
        const index = writes.length; writes.push(Buffer.from(bytes)); callbacks.push(0);
        const writable = socket.write(bytes, error => { callbacks[index] += 1; callback(error); });
        if (!writable) { falseWrites += 1; backpressure.resolve(undefined); }
        return writable;
      },
    }, isCurrent: () => true, isConnected: () => connector.inspect().state === 'connected',
    encode: bytes => { const encoded = transport.encode(bytes); onEncode?.(bytes); return encoded; },
    onFailure: error => failures.push(error),
  });
  /** @param {Buffer} bytes */
  function send(bytes) { return sender.enqueue(bytes, { signal: new AbortController().signal, deadlineMonoMs: clock.nowMonoMs() + 5000, commit: writeNow => writeNow() }); }
  let retiring = /** @type {Promise<{logicalIdle:import('../src/adapters/minecraft/frameTransport.js').Snapshot,native:import('../src/adapters/minecraft/frameTransport.js').Snapshot,sending:ReturnType<Sender['inspect']>,closed:Readonly<import('../src/adapters/minecraft/socketConnector.js').CloseResult>}>|null} */(null);
  function retire() {
    if (retiring) return retiring;
    sender.stop('fixtureFinished'); transport.cancel('fixtureFinished');
    const deadline = clock.nowMonoMs() + 2000;
    retiring = (async () => {
      const logicalIdle = await bounded(transport.idle(), clock, '客户端帧处理收尾', 2000);
      const native = await transport.waitForNativeJobs(deadline);
      const sending = await sender.settle(deadline);
      const closed = await connector.close(deadline);
      assert.equal(closed.status, 'closed'); assert.equal(closed.socketClosed, true);
      await bounded(socketClosed.promise, clock, '客户端Socket关闭', 2000);
      return { logicalIdle, native, sending, closed };
    })();
    return retiring;
  }
  async function cleanup() {
    try { await retire(); }
    finally {
      socket.destroy();
      try { await bounded(socketClosed.promise, clock, '客户端强制关闭', 2000); }
      finally { clock.dispose(); }
    }
  }
  try {
    const ready = bounded(connected.promise, clock, '客户端连接');
    assert.equal(connector.connect({ setSocket: owned => { assert.equal(owned, socket); } }).status, 'accepted');
    await ready; assert.equal(connector.inspect().state, 'connected');
  } catch (error) { await cleanup(); throw error; }
  return { clock, socket, sender, transport, connector, writes, callbacks, failures, send, retire, cleanup,
    get falseWrites() { return falseWrites; },
    backpressure: backpressure.promise,
    /** @param {((bytes:Buffer)=>void)|null} callback */ setOnEncode(callback) { onEncode = callback; } };
}

/** @typedef {Awaited<ReturnType<typeof localClient>>} Client */
/** @typedef {ReturnType<Client['send']>} SendRequest */

// 内核可同步接纳的数据量因平台而异；只追加真实帧，且限制总量与整个建压阶段的期限。
const pressureLimits = Object.freeze({ frames: 32, bodyBytes: 48 * 1024 * 1024, timeoutMs: 5000 });
/** @param {Client} client @param {Buffer} bytes @param {SendRequest[]} requests */
function trackSend(client, bytes, requests) {
  const request = client.send(bytes);
  void request.catch(() => {});
  requests.push(request);
}

/** @param {Client} client @param {Buffer[]} expected @param {SendRequest[]} requests @param {number} identityBase */
async function establishBackpressure(client, expected, requests, identityBase) {
  const deadline = client.clock.nowMonoMs() + pressureLimits.timeoutMs;
  let offeredBytes = expected.reduce((sum, bytes) => sum + bytes.length, 0);
  try {
    while (client.falseWrites === 0) {
      const remaining = deadline - client.clock.nowMonoMs();
      if (remaining <= 0) throw new Error('建压超过测试期限。');
      // 前一批实际提交后才补帧，避免通过扩大生产发送队列预算建立背压。
      await bounded(Promise.race([Promise.all(requests), client.backpressure]), client.clock, '实际Socket背压', remaining);
      if (client.falseWrites > 0) return;
      const size = 1500 * 1024;
      if (client.clock.nowMonoMs() >= deadline) throw new Error('建压超过测试期限。');
      if (expected.length >= pressureLimits.frames || offeredBytes + size > pressureLimits.bodyBytes) {
        throw new Error('达到建压帧数或字节上限。');
      }
      const bytes = body(identityBase + expected.length, size);
      expected.push(bytes); offeredBytes += size;
      trackSend(client, bytes, requests);
    }
  } catch (cause) {
    throw new Error(`真实TCP建压失败：offeredFrames=${expected.length}, offeredBodyBytes=${offeredBytes}, writtenFrames=${client.writes.length}, writtenWireBytes=${client.writes.reduce((sum, bytes) => sum + bytes.length, 0)}, observedWriteFalse=${client.falseWrites}, maxFrames=${pressureLimits.frames}, maxBodyBytes=${pressureLimits.bodyBytes}, maxWireBytes=${pressureLimits.frames * (frameTransportLimits.maxFrameBytes + 3)}, timeoutMs=${pressureLimits.timeoutMs}`, { cause });
  }
}

/** @param {Awaited<ReturnType<typeof localClient>>} client @param {ReturnType<typeof serverPeer>} peer @param {Buffer[]} expected */
async function assertWire(client, peer, expected) {
  await bounded(peer.closed, client.clock, '服务端关闭确认', 2000);
  await bounded(peer.transport.idle(), client.clock, '服务端解码完成', 2000);
  assert.deepEqual(peer.packets, expected);
  assert.deepEqual(Buffer.concat(peer.received), Buffer.concat(client.writes));
  assert.equal(client.writes.length, expected.length);
  assert.deepEqual(client.callbacks, expected.map(() => 1));
  assert.ok(client.falseWrites > 0);
  assert.deepEqual(client.failures, []); assert.deepEqual(peer.errors, []);
  const state = client.sender.inspect();
  assert.equal(state.pendingWriteCount, 0); assert.equal(state.pendingWriteBytes, 0); assert.equal(state.encodingCount, 0);
  assert.equal(client.transport.inspect().nativeJobs, 0); assert.equal(client.connector.inspect().socketClosed, true);
}

test('真实TCP压缩发送逐包FIFO、write(false)只写一次，取消在途编码后等待原生与Socket回收', { timeout: 15000 }, async t => {
  const server = await localServer([0]); t.after(server.close);
  const client = await localClient(server.port, 0, 'single'); t.after(client.cleanup);
  const peer = await server.waitForPeer(0);
  peer.socket.pause();
  const expected = Array.from({ length: 6 }, (_, index) => body(index + 1, (index < 2 ? 1500 : 64) * 1024));
  /** @type {SendRequest[]} */ const requests = [];
  expected.forEach(bytes => trackSend(client, bytes, requests));
  await establishBackpressure(client, expected, requests, 1000); peer.socket.resume();
  const results = await Promise.all(requests);
  assert.ok(results.every(result => result.status === 'accepted'));
  assert.ok(results.some(result => result.backpressured));
  await peer.waitForPackets(expected.length);
  assert.deepEqual(peer.packets, expected);
  const started = deferred();
  client.setOnEncode(() => started.resolve(undefined));
  const cancelledBody = Buffer.alloc(frameTransportLimits.maxBodyBytes, 9); cancelledBody.writeUInt32BE(999, 0);
  const cancelled = client.send(cancelledBody);
  const rejected = assert.rejects(cancelled, error => error instanceof OrderedPacketSenderError && error.code === 'closed');
  await bounded(started.promise, client.clock, '实际压缩启动');
  assert.equal(client.transport.inspect().nativeJobs, 1);
  const writesBeforeCancel = client.writes.length;
  const retirement = await client.retire();
  await rejected;
  assert.equal(retirement.logicalIdle.nativeJobs, 1); assert.equal(retirement.native.nativeJobs, 0);
  assert.equal(retirement.sending.pendingWriteCount, 0); assert.equal(retirement.sending.encodingCount, 0);
  assert.equal(client.writes.length, writesBeforeCancel);
  await assertWire(client, peer, expected); assert.deepEqual(server.errors, []);
});

test('真实双TCP连接交错背压与不同帧格式隔离，一侧取消压缩后另一侧继续完整交付', { timeout: 15000 }, async t => {
  const server = await localServer([0, null]); t.after(server.close);
  const first = await localClient(server.port, 0, 'first'); t.after(first.cleanup);
  const firstPeer = await server.waitForPeer(0);
  const second = await localClient(server.port, null, 'second'); t.after(second.cleanup);
  const secondPeer = await server.waitForPeer(1);
  firstPeer.socket.pause(); secondPeer.socket.pause();
  const firstExpected = Array.from({length: 6}, (_, index) => body(101 + index, (index < 2 ? 1500 : 64) * 1024));
  const secondExpected = Array.from({length: 6}, (_, index) => body(201 + index, (index < 2 ? 1500 : 64) * 1024));
  /** @type {SendRequest[]} */ const firstRequests = [];
  /** @type {SendRequest[]} */ const secondRequests = [];
  firstExpected.forEach((bytes, index) => { trackSend(first, bytes, firstRequests); trackSend(second, secondExpected[index], secondRequests); });
  await Promise.all([establishBackpressure(first, firstExpected, firstRequests, 2000), establishBackpressure(second, secondExpected, secondRequests, 3000)]);
  firstPeer.socket.resume(); secondPeer.socket.resume();
  const accepted = await Promise.all([...firstRequests, ...secondRequests]);
  assert.ok(accepted.every(result => result.status === 'accepted'));
  await Promise.all([firstPeer.waitForPackets(firstExpected.length), secondPeer.waitForPackets(secondExpected.length)]);
  const started = deferred(); first.setOnEncode(() => started.resolve(undefined));
  const cancelledBody = Buffer.alloc(frameTransportLimits.maxBodyBytes, 9); cancelledBody.writeUInt32BE(199, 0);
  const cancelled = first.send(cancelledBody);
  const rejection = assert.rejects(cancelled, error => error instanceof OrderedPacketSenderError && error.code === 'closed');
  const duringCancel = body(207, 120 * 1024); secondExpected.push(duringCancel);
  const survivor = second.send(duringCancel);
  await bounded(started.promise, first.clock, '第一连接实际压缩启动');
  assert.equal(first.transport.inspect().nativeJobs, 1);
  const retirement = await first.retire(); await rejection;
  assert.equal(retirement.logicalIdle.nativeJobs, 1); assert.equal(retirement.native.nativeJobs, 0);
  await survivor; await assertWire(first, firstPeer, firstExpected);
  assert.equal(second.sender.inspect().terminal, null); assert.equal(second.connector.inspect().state, 'connected');
  assert.equal(second.transport.inspect().compressionThreshold, null);
  const afterClose = body(208, 136 * 1024); secondExpected.push(afterClose);
  await second.send(afterClose); await secondPeer.waitForPackets(secondExpected.length);
  const secondRetirement = await second.retire();
  assert.equal(secondRetirement.native.nativeJobs, 0); assert.equal(secondRetirement.closed.socketClosed, true);
  await assertWire(second, secondPeer, secondExpected); assert.deepEqual(server.errors, []);
});

test('真实TCP背压写回调仍挂起时stop后settle继续等待，恢复接收才完成收尾', { timeout: 15000 }, async t => {
  const server = await localServer([null]); t.after(server.close);
  const client = await localClient(server.port, null, 'writeCallbacks'); t.after(client.cleanup);
  const peer = await server.waitForPeer(0); peer.socket.pause();
  const offered = Array.from({length: 6}, (_, index) => body(301 + index, (index < 2 ? 1500 : 64) * 1024));
  /** @type {SendRequest[]} */ const requests = [];
  offered.forEach(bytes => trackSend(client, bytes, requests));
  await establishBackpressure(client, offered, requests, 4000);
  // 保留背压后的排队取消覆盖，不能让拒绝断言落在空数组上。
  const queuedTail = body(4999, 64 * 1024);
  assert.ok(offered.length < pressureLimits.frames);
  assert.ok(offered.reduce((sum, bytes) => sum + bytes.length, 0) + queuedTail.length <= pressureLimits.bodyBytes);
  offered.push(queuedTail); trackSend(client, queuedTail, requests);
  const outcomes = Promise.allSettled(requests);
  const submitted = client.writes.length;
  assert.ok(submitted > 0); assert.ok(client.sender.inspect().pendingWriteCount > 0);
  assert.ok(client.callbacks.some(count => count === 0));
  client.sender.stop('writeCallbacksPending'); client.transport.cancel('writeCallbacksPending');
  const deadline = client.clock.nowMonoMs() + 2000;
  await client.transport.idle();
  assert.equal((await client.transport.waitForNativeJobs(deadline)).nativeJobs, 0);
  let completed = false;
  const settling = client.sender.settle(deadline);
  void settling.then(() => { completed = true; }, () => {});
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
  assert.equal(completed, false); assert.ok(client.sender.inspect().pendingWriteCount > 0);
  peer.socket.resume();
  const sending = await settling;
  assert.equal(sending.pendingWriteCount, 0); assert.equal(sending.pendingWriteBytes, 0);
  assert.equal(sending.terminal?.reason, 'writeCallbacksPending');
  const result = await outcomes;
  assert.equal(result.filter(entry => entry.status === 'fulfilled').length, submitted);
  assert.ok(result.length > submitted);
  for (const entry of result.slice(submitted)) {
    assert.equal(entry.status, 'rejected');
    if (entry.status === 'rejected') assert.ok(entry.reason instanceof OrderedPacketSenderError && entry.reason.code === 'closed');
  }
  const retirement = await client.retire();
  assert.equal(retirement.closed.status, 'closed'); assert.equal(retirement.closed.socketClosed, true);
  await assertWire(client, peer, offered.slice(0, submitted)); assert.deepEqual(server.errors, []);
});
