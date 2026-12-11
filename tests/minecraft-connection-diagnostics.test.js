import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMinecraftConnectionDriver, MinecraftConnectionError } from '../src/adapters/minecraft/minecraftConnectionDriver.js';
import { createConnectionFailureDiagnostic } from '../src/adapters/minecraft/connectionFailureDiagnostic.js';
import { FrameTransportError, frameTransportLimits } from '../src/adapters/minecraft/frameTransport.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/connection-diagnostics.js').ConnectionFailureDiagnostic} Diagnostic */
/** @typedef {import('../src/contracts/kernel.js').SessionSnapshot} SessionSnapshot */
/** @template T */
function deferred() {
  /** @type {(value:T)=>void} */ let resolve = () => {};
  const promise = new Promise(/** @param {(value:T)=>void} done */ done => { resolve = done; });
  return { promise, resolve };
}
async function flush() {
  for (let index = 0; index < 3; index++) await new Promise(resolve => setImmediate(resolve));
}
/** @param {string} name @param {Record<string,unknown>} [params] */
function packetFrame(name, params = {}) {
  const body = Buffer.from(JSON.stringify({ name, params }));
  const header = [];
  let length = body.length;
  do { const byte = length & 127; length >>>= 7; header.push(length ? byte | 128 : byte); } while (length);
  return Buffer.concat([Buffer.from(header), body]);
}

class DiagnosticSocket extends EventEmitter {
  closed = false;
  connect() { this.emit('connect'); return this; }
  /** @param {Buffer} bytes @param {(error?:Error|null)=>void} done */
  write(bytes, done) { done(); return true; }
  end() { return this.destroy(); }
  destroy() { if (!this.closed) { this.closed = true; this.emit('close'); } return this; }
}

/** @param {{decodeFailure?:unknown,reduce?:()=>void|Promise<void>,replyTimeoutMs?:number,packetTimeoutMs?:number}} [options] */
function fixture(options = {}) {
  const clock = new FakeClock(), controller = new AbortController(), socket = new DiagnosticSocket();
  /** @type {{error:MinecraftConnectionError,diagnostic:Diagnostic}[]} */ const failures = [];
  /** @type {SessionSnapshot} */
  const snapshot = { sessionRef: 'diagnostic-session', epoch: 1, dimensionEpoch: 1, executionGeneration: 1,
    state: 'connecting', gameVersion: '1.21.1', dimensionRef: null, isolated: false };
  const scope = () => Object.freeze({ ...snapshot, configurationEpoch: 0 });
  const connection = createMinecraftConnectionDriver({
    endpoint: { host: '127.0.0.1', port: 25565 }, username: 'Steve',
    clientSettings: { locale: 'zh_cn', viewDistance: 2, chatFlags: 0, chatColors: true, skinParts: 127,
      mainHand: 1, enableTextFiltering: false, enableServerListing: true },
    getSessionSnapshot: () => snapshot, getChunkRate: () => 8, createSocket: () => socket,
    replyTimeoutMs: options.replyTimeoutMs ?? 20, cleanupTimeoutMs: 100,
    ...(options.packetTimeoutMs !== undefined ? { packetTimeoutMs: options.packetTimeoutMs } : {}),
    onFailure: (error, diagnostic) => { failures.push({ error, diagnostic }); },
    createBoundary: (state, direction) => ({
      encode: value => Buffer.from(JSON.stringify(value)),
      decode: bytes => {
        if (Object.hasOwn(options, 'decodeFailure')) throw options.decodeFailure;
        return { state, direction, data: JSON.parse(bytes.toString()), packetId: 0, metadata: { size: bytes.length } };
      },
      inspect: () => ({ state, direction, version: '1.21.1', disposed: false, packetCount: 0, failedPorts: [] }),
      dispose: () => ({ disposed: true, requestsComplete: true, failedPorts: [] }),
    }),
    createDomain: () => ({ beginConfiguration: () => true, reduce: async () => { await options.reduce?.(); },
      synchronization: () => null, close: () => true }),
  }).createConnection({
    context: { contextRef: 'diagnostic-context', sessionRef: snapshot.sessionRef,
      signal: controller.signal, clock, deadlineMonoMs: 1000 },
    initialDimensionEpoch: 1, initialExecutionGeneration: 1,
    sessionPort: { read: scope, beginConfiguration: scope, bindWorld: scope, rebuildWorld: scope,
      awaitRespawn: scope, beginRespawnRequest: scope, correctPosition: scope, invalidateClientPosition: scope },
    onReady: () => {}, onDisconnect: () => {},
  });
  async function close() {
    await connection.close();
    assert.equal(clock.pendingCount, 0);
    for (const event of ['connect', 'data', 'end', 'error', 'close', 'drain']) assert.equal(socket.listenerCount(event), 0, event);
  }
  return { clock, socket, connection, failures, close };
}

test('连接非法帧锁存首个白名单原因、压缩和阶段，回调首参及关闭读回兼容', { timeout: 5000 }, async t => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.connection.inspect().failureDiagnostic, null);
  await f.connection.start();
  f.socket.emit('data', packetFrame('compress', { threshold: 64 }));
  await flush();
  assert.equal(f.connection.inspect().frame?.compressionThreshold, 64);
  f.socket.emit('data', Buffer.from([0]));
  await flush();
  assert.equal(f.failures.length, 1);
  const first = f.failures[0], diagnostic = first.diagnostic;
  assert.ok(first.error instanceof MinecraftConnectionError);
  assert.equal(first.error, f.connection.inspect().failure);
  assert.equal(diagnostic, f.connection.inspect().failureDiagnostic);
  assert.equal(diagnostic.code, 'framingFailed');
  assert.deepEqual(diagnostic.causes, [{ source: 'frame', code: 'invalidFrameLength', category: 'error' }]);
  assert.deepEqual(diagnostic.protocol, { incomingState: 'login', outgoingState: 'login' });
  assert.equal(diagnostic.frame?.compressionThreshold, 64);
  assert.equal(diagnostic.frame?.queuedInputBytes, 1);
  assert.equal(diagnostic.frame?.retainedInputBytes, 1);
  assert.equal(diagnostic.frame?.queuedChunks, 1);
  assert.equal(f.connection.inspect().frame?.queuedInputBytes, 0);
  assert.ok(Object.isFrozen(diagnostic) && Object.isFrozen(diagnostic.causes) && Object.isFrozen(diagnostic.causes[0]));
  assert.ok(Object.isFrozen(diagnostic.protocol) && Object.isFrozen(diagnostic.frame));
  f.socket.emit('data', Buffer.from([255, 255, 255, 255, 255]));
  await f.connection.close();
  assert.equal(f.failures.length, 1);
  assert.equal(f.connection.inspect().closed, true);
  assert.equal(f.connection.inspect().failureDiagnostic, diagnostic);
});

test('实际连接处理超时保留packetTimeout及活动帧计数，迟到归约不覆盖首错', { timeout: 5000 }, async t => {
  const entered = deferred(), release = deferred();
  const f = fixture({ reduce: async () => { entered.resolve(undefined); await release.promise; } });
  t.after(async () => { release.resolve(undefined); await f.close(); });
  await f.connection.start();
  f.socket.emit('data', packetFrame('success', { username: 'Steve', uuid: '5627dd98-e6be-3c21-b8a8-e92344183641', properties: [] }));
  await entered.promise;
  f.clock.advanceTo(20);
  assert.equal(f.failures.length, 1);
  const diagnostic = f.failures[0].diagnostic;
  assert.equal(diagnostic.code, 'framingFailed');
  assert.deepEqual(diagnostic.causes, [{ source: 'frame', code: 'packetTimeout', category: 'error' }]);
  assert.ok(diagnostic.frame && diagnostic.frame.activeFrameBytes !== null && diagnostic.frame.activeFrameBytes > 0);
  release.resolve(undefined);
  await f.connection.close();
  assert.equal(f.connection.inspect().frame?.activeFrameBytes, 0);
  assert.equal(f.connection.inspect().failureDiagnostic, diagnostic);
  assert.equal(f.failures.length, 1);
});

test('未知异常和仿冒机器码只保留类别，消息堆栈端点及访问器不进入连接诊断', { timeout: 5000 }, async t => {
  const secret = 'sensitive-payload-and-credential';
  let reads = 0;
  const native = new Error(secret);
  native.stack = secret;
  Object.defineProperty(native, 'code', { get() { reads++; throw new Error(secret); } });
  const fake = { name: 'FrameTransportError', code: 'invalidFrameLength', message: secret, endpoint: secret,
    get cause() { reads++; throw new Error(secret); } };
  for (const error of [native, fake]) await t.test(error === native ? 'Error' : '仿冒对象', async st => {
    const f = fixture({ decodeFailure: error }); st.after(f.close);
    await f.connection.start();
    f.socket.emit('data', packetFrame('unused'));
    await flush();
    assert.equal(f.failures.length, 1);
    const diagnostic = f.failures[0].diagnostic;
    assert.deepEqual(diagnostic.causes, [
      { source: 'frame', code: 'packetCallbackFailed', category: 'error' },
      { source: 'unknown', code: null, category: error === native ? 'error' : 'object' },
    ]);
    const serialized = JSON.stringify(diagnostic);
    assert.equal(serialized.includes(secret), false);
    assert.equal(serialized.includes('127.0.0.1'), false);
    assert.equal(serialized.includes('25565'), false);
    assert.equal(serialized.includes('message'), false);
    assert.equal(serialized.includes('stack'), false);
  });
  assert.equal(reads, 0);
});

test('诊断拒绝非白名单码并约束cause深度及缓冲计数，未知代理不触发读取', () => {
  const secret = 'credential-in-code';
  const root = new FrameTransportError(secret, secret);
  root.cause = root;
  const diagnostic = createConnectionFailureDiagnostic({ code: secret, cause: root,
    protocol: { incomingState: secret, outgoingState: 'play' },
    frame: { compressionThreshold: 2147483648, queuedInputBytes: Number.MAX_SAFE_INTEGER,
      retainedInputBytes: -1, queuedChunks: Number.MAX_SAFE_INTEGER, activeFrameBytes: Number.MAX_SAFE_INTEGER,
      encodingBytes: Number.MAX_SAFE_INTEGER, encodingCount: Number.MAX_SAFE_INTEGER, nativeJobs: Number.MAX_SAFE_INTEGER } });
  assert.equal(diagnostic.code, 'unknown');
  assert.deepEqual(diagnostic.causes, [{ source: 'frame', code: null, category: 'error' }]);
  assert.deepEqual(diagnostic.protocol, { incomingState: null, outgoingState: 'play' });
  assert.equal(diagnostic.frame?.compressionThreshold, null);
  assert.equal(diagnostic.frame?.queuedInputBytes, frameTransportLimits.maxInputBytes);
  assert.equal(diagnostic.frame?.retainedInputBytes, null);
  assert.equal(diagnostic.frame?.queuedChunks, frameTransportLimits.maxInputChunks);
  assert.equal(diagnostic.frame?.activeFrameBytes, frameTransportLimits.maxFrameBytes);
  assert.equal(diagnostic.frame?.encodingBytes, frameTransportLimits.maxEncodeBytes);
  assert.equal(diagnostic.frame?.encodingCount, frameTransportLimits.maxEncodeOperations);
  assert.equal(diagnostic.frame?.nativeJobs, frameTransportLimits.maxEncodeOperations + 1);
  assert.equal(JSON.stringify(diagnostic).includes(secret), false);
  const proxy = new Proxy({}, { get() { throw new Error(secret); }, getPrototypeOf() { throw new Error(secret); } });
  assert.deepEqual(createConnectionFailureDiagnostic({ code: 'framingFailed', cause: proxy, protocol: null, frame: null }).causes,
    [{ source: 'unknown', code: null, category: 'proxy' }]);
  const forged = Object.assign(Object.create(FrameTransportError.prototype), { code: 'invalidFrameLength', message: secret });
  assert.deepEqual(createConnectionFailureDiagnostic({ code: 'framingFailed', cause: forged, protocol: null, frame: null }).causes,
    [{ source: 'unknown', code: null, category: 'object' }]);
  let chain = new FrameTransportError('invalidFrameLength', secret);
  for (let index = 0; index < 8; index++) chain = new FrameTransportError('packetCallbackFailed', secret, chain);
  assert.equal(createConnectionFailureDiagnostic({ code: 'framingFailed', cause: chain, protocol: null, frame: null }).causes.length, 4);
});

test('正常连接关闭不产生失败诊断', { timeout: 5000 }, async t => {
  const f = fixture(); t.after(f.close);
  await f.connection.start();
  await f.connection.close();
  assert.equal(f.failures.length, 0);
  assert.equal(f.connection.inspect().failure, null);
  assert.equal(f.connection.inspect().failureDiagnostic, null);
});

test('packetTimeoutMs可独立覆盖入站帧超时并校验边界范围', { timeout: 5000 }, async t => {
  for (const bad of [0, -1, 10001, NaN, Infinity]) assert.throws(() => fixture({ packetTimeoutMs: bad }), TypeError);
  const entered = deferred(), release = deferred();
  const f = fixture({ replyTimeoutMs: 20, packetTimeoutMs: 100, reduce: async () => { entered.resolve(undefined); await release.promise; } });
  t.after(async () => { release.resolve(undefined); await f.close(); });
  await f.connection.start();
  f.socket.emit('data', packetFrame('success', { username: 'Steve', uuid: '5627dd98-e6be-3c21-b8a8-e92344183641', properties: [] }));
  await entered.promise;
  f.clock.advanceTo(20);
  assert.equal(f.failures.length, 0);
  f.clock.advanceTo(100);
  assert.equal(f.failures.length, 1);
  assert.equal(f.failures[0].diagnostic.code, 'framingFailed');
  assert.deepEqual(f.failures[0].diagnostic.causes, [{ source: 'frame', code: 'packetTimeout', category: 'error' }]);
});
