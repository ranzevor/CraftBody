import { Buffer } from 'node:buffer';
import { constants, deflate, inflate } from 'node:zlib';

/** @typedef {import('../../contracts/kernel.js').ClockPort} ClockPort */
/** @typedef {Readonly<{state:'error'|'cancelled'|'ended',code:string,error:FrameTransportError|null}>} Terminal */
/** @typedef {Readonly<{state:'open'|'error'|'cancelled'|'ended',compressionThreshold:number|null,queuedInputBytes:number,retainedInputBytes:number,queuedChunks:number,activeFrameBytes:number,encodingBytes:number,encodingCount:number,nativeJobs:number,terminal:Terminal|null}>} Snapshot */
/** @typedef {{deadlineMonoMs:number,promise:Promise<Snapshot>,resolve:(snapshot:Snapshot)=>void,reject:(error:unknown)=>void,finished:boolean,installing:boolean,checking:boolean,timerFired:boolean,pendingFailure:FrameTransportError|null,cancelTimer:()=>void}} NativeJobsWait */

export const frameTransportLimits = Object.freeze({
  maxFrameBytes: 2097151,
  maxBodyBytes: 2097151,
  maxInputBytes: 4194304,
  maxInputChunks: 256,
  maxQueuedFrames: 128,
  maxEncodeBytes: 4194304,
  maxEncodeOperations: 16,
  framesPerTurn: 16,
  maxPacketTimeoutMs: 10000,
});

export class FrameTransportError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = 'FrameTransportError';
    this.code = code;
  }
}

/** @param {number} value */
function varint(value) {
  const bytes = [];
  do {
    const byte = value & 127;
    value >>>= 7;
    bytes.push(value ? byte | 128 : byte);
  } while (value);
  return Buffer.from(bytes);
}

/** @param {number|null} value */
function validThreshold(value) {
  return value === null || Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
}

/** @param {Buffer} payload */
function dataLength(payload) {
  let value = 0;
  for (let index = 0; index < 5; index += 1) {
    if (index >= payload.length) throw new FrameTransportError('truncatedDataLength', '压缩包缺少完整的数据长度。');
    const byte = payload[index];
    if (index === 4 && (byte & 240)) throw new FrameTransportError('invalidDataLength', '压缩数据长度超出 VarInt 范围。');
    value += (byte & 127) * 2 ** (7 * index);
    if (!(byte & 128)) {
      if (value > frameTransportLimits.maxBodyBytes) throw new FrameTransportError('invalidDataLength', '压缩数据长度为负数或超过包体上限。');
      return { value, size: index + 1 };
    }
  }
  throw new FrameTransportError('invalidDataLength', '压缩数据长度超出 VarInt 范围。');
}

/** @param {Buffer} payload */
function makeFrame(payload) {
  if (!payload.length || payload.length > frameTransportLimits.maxFrameBytes) throw new FrameTransportError('invalidFrameLength', '网络帧长度为空或超过上限。');
  return Buffer.concat([varint(payload.length), payload]);
}

/**
 * @param {{clock:ClockPort,onPacket:(body:Buffer)=>unknown,onError:(error:FrameTransportError,snapshot:Snapshot)=>unknown,compressionThreshold?:number|null,packetTimeoutMs?:number}} options
 */
export function createFrameTransport({ clock, onPacket, onError, compressionThreshold = null, packetTimeoutMs = 1000 }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || typeof clock.scheduleAt !== 'function' || typeof onPacket !== 'function' || typeof onError !== 'function') throw new TypeError('帧传输需要时钟、包体回调和错误端口。');
  if (!validThreshold(compressionThreshold)) throw new RangeError('压缩阈值必须为空或为0至2147483647之间的整数。');
  if (!Number.isFinite(packetTimeoutMs) || packetTimeoutMs <= 0 || packetTimeoutMs > frameTransportLimits.maxPacketTimeoutMs) throw new RangeError('包处理期限必须为正有限值且不超过 10000 毫秒。');

  /** @type {{data:Buffer,offset:number}[]} */
  const chunks = [];
  let unreadBytes = 0;
  let retainedBytes = 0;
  let activeFrameBytes = 0;
  let encodingBytes = 0;
  let encodingCount = 0;
  let nativeJobs = 0;
  let inputEnded = false;
  let processing = false;
  /** @type {ReturnType<typeof setImmediate>|null} */
  let scheduled = null;
  /** @type {Terminal|null} */
  let terminal = null;
  let generation = 0;
  let lastNow = -Infinity;
  let threshold = compressionThreshold;
  let headerStarted = false;
  let frameThreshold = threshold;
  /** @type {Set<()=>void>} */
  const abortWaiters = new Set();
  /** @type {Promise<Snapshot>|null} */
  let idlePromise = null;
  /** @type {((snapshot:Snapshot)=>void)|null} */
  let resolveIdle = null;
  /** @type {NativeJobsWait|null} */
  let nativeJobsWait = null;

  /** @returns {Snapshot} */
  function inspect() {
    return Object.freeze({ state: terminal?.state ?? 'open', compressionThreshold: threshold, queuedInputBytes: unreadBytes, retainedInputBytes: retainedBytes, queuedChunks: chunks.length, activeFrameBytes, encodingBytes, encodingCount, nativeJobs, terminal });
  }

  function settleIdle() {
    if (processing || scheduled || encodingCount) return;
    const resolve = resolveIdle;
    idlePromise = null;
    resolveIdle = null;
    resolve?.(inspect());
  }

  /** @param {Terminal} result */
  function terminate(result) {
    if (terminal) return terminal;
    terminal = result;
    const failureSnapshot = result.error ? inspect() : null;
    generation += 1;
    if (scheduled) clearImmediate(scheduled);
    scheduled = null;
    chunks.length = 0;
    unreadBytes = 0;
    retainedBytes = 0;
    headerStarted = false;
    for (const abort of [...abortWaiters]) abort();
    if (result.error && failureSnapshot) {
      try { Promise.resolve(onError(result.error, failureSnapshot)).catch(() => {}); } catch {}
    }
    settleIdle();
    return result;
  }

  /** @param {string} code @param {string} message @param {unknown} [cause] */
  function fail(code, message, cause) {
    const error = cause instanceof FrameTransportError ? cause : new FrameTransportError(code, message, cause);
    return terminate(Object.freeze({ state: 'error', code: error.code, error }));
  }

  function terminalError() {
    return terminal?.error ?? new FrameTransportError(terminal?.code ?? 'transportClosed', '帧传输已经结束。');
  }

  function nowMonoMs() {
    const now = clock.nowMonoMs();
    if (!Number.isFinite(now) || now < 0 || now < lastNow) throw new FrameTransportError('invalidClock', '帧处理时钟无效或倒退。');
    lastNow = now;
    return now;
  }

  /** @param {unknown} error */
  function nativeJobsError(error) {
    return error instanceof FrameTransportError ? error : new FrameTransportError('nativeJobsWaitFailed', '原生作业收尾端口执行失败。', error);
  }

  /** @param {()=>void} cancel @returns {FrameTransportError|null} */
  function releaseNativeJobsTimer(cancel) {
    try {
      const result = /** @type {unknown} */(cancel());
      if (result && typeof /** @type {any} */(result).then === 'function') {
        void Promise.resolve(result).catch(() => {});
        return new FrameTransportError('nativeJobsTimerFailed', '原生作业收尾计时器未同步释放。');
      }
      return null;
    } catch (error) { return new FrameTransportError('nativeJobsTimerFailed', '原生作业收尾计时器无法释放。', error); }
  }

  /** @param {NativeJobsWait} wait @param {unknown|null} error */
  function finishNativeJobsWait(wait, error) {
    if (wait.finished) return;
    if (wait.installing || wait.checking) {
      if (error !== null && wait.pendingFailure === null) wait.pendingFailure = nativeJobsError(error);
      return;
    }
    wait.finished = true;
    const cancel = wait.cancelTimer;
    wait.cancelTimer = () => {};
    const releaseError = releaseNativeJobsTimer(cancel);
    let failure = error === null ? releaseError : nativeJobsError(error);
    if (!failure) {
      try {
        if (nowMonoMs() >= wait.deadlineMonoMs) failure = new FrameTransportError('nativeJobsTimeout', '原生压缩作业未在收尾期限前释放。');
      } catch (cause) { failure = nativeJobsError(cause); }
    }
    failure ? wait.reject(failure) : wait.resolve(inspect());
  }

  /** @param {boolean} [timerFired] */
  function settleNativeJobs(timerFired = false) {
    const wait = nativeJobsWait;
    if (!wait || wait.finished) return;
    if (timerFired) wait.timerFired = true;
    if (wait.checking) return;
    wait.checking = true;
    /** @type {FrameTransportError|null} */
    let failure = null;
    try {
      const now = nowMonoMs();
      if (now >= wait.deadlineMonoMs) failure = new FrameTransportError('nativeJobsTimeout', '原生压缩作业未在收尾期限前释放。');
      else if (wait.timerFired) failure = new FrameTransportError('nativeJobsTimerEarly', '原生作业收尾计时器提前触发。');
    } catch (error) { failure = nativeJobsError(error); }
    finally { wait.checking = false; }
    if (failure || wait.pendingFailure) finishNativeJobsWait(wait, wait.pendingFailure ?? failure);
    else if (!nativeJobs) finishNativeJobsWait(wait, null);
  }

  function deadline() {
    const now = nowMonoMs();
    const result = now + packetTimeoutMs;
    if (!Number.isFinite(result)) throw new FrameTransportError('invalidClock', '帧处理期限无效。');
    return result;
  }

  /** @template T @param {()=>T|PromiseLike<T>} start @param {number} token @param {number} expiresAt @returns {Promise<T>} */
  function bounded(start, token, expiresAt) {
    return new Promise((resolve, reject) => {
      let finished = false;
      let cancelTimer = () => {};
      /** @param {unknown} error @param {T} [value] */
      function finish(error, value) {
        if (finished) return;
        finished = true;
        cancelTimer();
        abortWaiters.delete(abort);
        error === null ? resolve(/** @type {T} */(value)) : reject(error);
      }
      const abort = () => finish(terminalError());
      abortWaiters.add(abort);
      try {
        cancelTimer = clock.scheduleAt(expiresAt, () => fail('packetTimeout', '包处理超过内部期限。'));
        if (finished) { cancelTimer(); return; }
        if (terminal || generation !== token) { abort(); return; }
        if (nowMonoMs() >= expiresAt) { fail('packetTimeout', '包处理超过内部期限。'); return; }
        if (terminal || generation !== token) { abort(); return; }
        Promise.resolve(start()).then(value => {
          if (finished) return;
          try {
            if (terminal || generation !== token) { abort(); return; }
            if (nowMonoMs() >= expiresAt) { fail('packetTimeout', '包处理超过内部期限。'); return; }
            finish(null, value);
          } catch (error) { finish(error); }
        }, error => finish(error));
      } catch (error) { finish(error); }
    });
  }

  /** @param {boolean} complete */
  function scanQueue(complete) {
    let index = 0;
    let offset = chunks[0]?.offset ?? 0;
    let remaining = unreadBytes;
    let frames = 0;
    function read() {
      if (!remaining) return null;
      while (offset === chunks[index].data.length) { index += 1; offset = chunks[index].offset; }
      remaining -= 1;
      return chunks[index].data[offset++];
    }
    /** @param {number} count */
    function skip(count) {
      while (count) {
        const take = Math.min(count, chunks[index].data.length - offset);
        offset += take; remaining -= take; count -= take;
        if (count && offset === chunks[index].data.length) { index += 1; offset = chunks[index].offset; }
      }
    }
    while (remaining) {
      if (++frames > frameTransportLimits.maxQueuedFrames) throw new FrameTransportError('decodeQueueBudget', '待处理网络帧超过排队预算。');
      let length = 0;
      let size = 0;
      for (; size < 3; size += 1) {
        const byte = read();
        if (byte === null) {
          if (complete) throw new FrameTransportError('truncatedFrame', '输入结束时网络帧长度不完整。');
          return;
        }
        length += (byte & 127) * 2 ** (7 * size);
        if (!(byte & 128)) break;
      }
      if (size === 3 || !length || length > frameTransportLimits.maxFrameBytes) throw new FrameTransportError('invalidFrameLength', '网络帧长度必须为最多三字节的正 VarInt。');
      if (remaining < length) {
        if (complete) throw new FrameTransportError('truncatedFrame', '输入结束时网络帧包体不完整。');
        return;
      }
      skip(length);
    }
  }

  /** @param {number} offset */
  function peek(offset) {
    for (const chunk of chunks) {
      const available = chunk.data.length - chunk.offset;
      if (offset < available) return chunk.data[chunk.offset + offset];
      offset -= available;
    }
    return null;
  }

  /** @param {number} count @param {Buffer|null} target */
  function consume(count, target) {
    let written = 0;
    while (count) {
      const chunk = chunks[0];
      const take = Math.min(count, chunk.data.length - chunk.offset);
      if (target) chunk.data.copy(target, written, chunk.offset, chunk.offset + take);
      chunk.offset += take; count -= take; unreadBytes -= take; written += take;
      if (chunk.offset === chunk.data.length) { retainedBytes -= chunk.data.length; chunks.shift(); }
    }
  }

  function peekFrameHeader() {
    let length = 0;
    let size = 0;
    for (; size < 3; size += 1) {
      const byte = peek(size);
      if (byte === null) return null;
      length += (byte & 127) * 2 ** (7 * size);
      if (!(byte & 128)) break;
    }
    if (size === 3 || !length || length > frameTransportLimits.maxFrameBytes) throw new FrameTransportError('invalidFrameLength', '网络帧长度必须为最多三字节的正 VarInt。');
    return { length, size: size + 1 };
  }

  function nextReadSize() {
    if (terminal || inputEnded || processing || scheduled) return 0;
    // 每个新帧至少占两个字节。半帧先占一个名额，长度已知时可以直接读完包体。
    let size = frameTransportLimits.maxQueuedFrames * 2;
    if (unreadBytes) {
      const header = peekFrameHeader();
      const missing = header ? header.size + header.length - unreadBytes : 1;
      size = missing + (frameTransportLimits.maxQueuedFrames - 1) * 2;
    }
    return Math.min(size, Math.max(1, frameTransportLimits.maxInputBytes - retainedBytes));
  }

  function nextFrame() {
    if (!unreadBytes) return null;
    if (!headerStarted) { headerStarted = true; frameThreshold = threshold; }
    const header = peekFrameHeader();
    if (!header || unreadBytes < header.size + header.length) return null;
    const { size, length } = header;
    consume(size, null);
    const payload = Buffer.allocUnsafe(length);
    consume(length, payload);
    activeFrameBytes = length;
    return { payload, threshold: frameThreshold };
  }

  /** @param {Buffer} input @param {number} expected @returns {Promise<Buffer>} */
  function inflateBody(input, expected) {
    nativeJobs += 1;
    return new Promise((resolve, reject) => {
      let finished = false;
      /** @param {unknown} error @param {unknown} [output] */
      function complete(error, output) {
        if (finished) return;
        finished = true;
        try {
          if (error) { reject(new FrameTransportError('invalidCompressedBody', '压缩包体无法完整解压。', error)); return; }
          const result = /** @type {{buffer:Buffer,engine:{bytesWritten:number}}} */(output);
          if (result.buffer.length !== expected) { reject(new FrameTransportError('decompressedLengthMismatch', '解压长度与声明不符。')); return; }
          if (result.engine.bytesWritten !== input.length) { reject(new FrameTransportError('compressedTrailingBytes', '压缩数据包含未消费的尾部。')); return; }
          resolve(result.buffer);
        } catch (cause) { reject(new FrameTransportError('invalidCompressedBody', '压缩包体无法完整解压。', cause)); }
        finally { nativeJobs -= 1; settleNativeJobs(); }
      }
      try { inflate(input, { info: true, maxOutputLength: expected, finishFlush: constants.Z_FINISH }, complete); }
      catch (error) { complete(error); }
    });
  }

  /** @param {Buffer} body @returns {Promise<Buffer>} */
  function deflateBody(body) {
    nativeJobs += 1;
    return new Promise((resolve, reject) => {
      let finished = false;
      /** @param {unknown} error @param {Buffer} [output] */
      function complete(error, output) {
        if (finished) return;
        finished = true;
        try { error ? reject(new FrameTransportError('compressionFailed', '包体压缩失败或超过网络帧上限。', error)) : resolve(/** @type {Buffer} */(output)); }
        finally { nativeJobs -= 1; settleNativeJobs(); }
      }
      try { deflate(body, { maxOutputLength: frameTransportLimits.maxFrameBytes }, complete); }
      catch (error) { complete(error); }
    });
  }

  /** @param {Buffer} payload @param {number|null} mode @param {number} token @param {number} expiresAt */
  async function decodeBody(payload, mode, token, expiresAt) {
    if (mode === null) return payload;
    const declaration = dataLength(payload);
    const body = payload.subarray(declaration.size);
    if (!body.length) throw new FrameTransportError('emptyBody', '网络包体不能为空。');
    if (!declaration.value) {
      if (body.length >= mode) throw new FrameTransportError('uncompressedAtThreshold', '达到压缩阈值的包体必须使用压缩形式。');
      return body;
    }
    if (declaration.value < mode) throw new FrameTransportError('compressedBelowThreshold', '压缩包体的声明长度低于压缩阈值。');
    return bounded(() => inflateBody(body, declaration.value), token, expiresAt);
  }

  async function pump() {
    if (terminal) { settleIdle(); return; }
    processing = true;
    let needsInput = false;
    try {
      for (let count = 0; count < frameTransportLimits.framesPerTurn && !terminal; count += 1) {
        const frame = nextFrame();
        if (!frame) {
          needsInput = true;
          if (inputEnded) {
            if (unreadBytes) throw new FrameTransportError('truncatedFrame', '输入结束时网络帧不完整。');
            terminate(Object.freeze({ state: 'ended', code: 'inputEnded', error: null }));
          }
          break;
        }
        const token = generation;
        const expiresAt = deadline();
        const body = await decodeBody(frame.payload, frame.threshold, token, expiresAt);
        if (terminal || generation !== token) break;
        try { await bounded(() => onPacket(body), token, expiresAt); }
        catch (error) { if (!terminal) fail('packetCallbackFailed', '包体回调执行失败。', error); break; }
        if (terminal || generation !== token) break;
        activeFrameBytes = 0;
        headerStarted = false;
      }
    } catch (error) { if (!terminal) fail('packetDecodeFailed', '网络帧解码失败。', error); }
    finally {
      activeFrameBytes = 0;
      processing = false;
      if (!terminal && !needsInput && (unreadBytes || inputEnded)) schedulePump();
      settleIdle();
    }
  }

  function schedulePump() {
    if (terminal || processing || scheduled) return;
    scheduled = setImmediate(() => { scheduled = null; void pump(); });
  }

  /** @param {Buffer} chunk */
  function decode(chunk) {
    if (terminal) return false;
    if (inputEnded) { fail('inputAfterEnd', '输入结束后不能继续提交网络数据。'); return false; }
    if (!Buffer.isBuffer(chunk) || !chunk.length) { fail('invalidInput', '网络输入必须为非空 Buffer。'); return false; }
    if (retainedBytes + chunk.length > frameTransportLimits.maxInputBytes || chunks.length >= frameTransportLimits.maxInputChunks) { fail('decodeBufferBudget', '网络输入超过累计缓冲预算。'); return false; }
    if (!headerStarted && !processing && !unreadBytes) { headerStarted = true; frameThreshold = threshold; }
    const copy = Buffer.from(chunk);
    chunks.push({ data: copy, offset: 0 });
    unreadBytes += copy.length;
    retainedBytes += copy.length;
    try { scanQueue(false); } catch (error) { fail('invalidInput', '网络输入不符合帧边界。', error); return false; }
    schedulePump();
    return true;
  }

  /** @param {Buffer} body @returns {Promise<Buffer>} */
  async function encode(body) {
    if (terminal) throw terminalError();
    if (!Buffer.isBuffer(body) || !body.length || body.length > frameTransportLimits.maxBodyBytes) {
      fail('invalidBodyLength', '待编码包体必须为非空且不超过上限的 Buffer。');
      throw terminalError();
    }
    if (encodingCount >= frameTransportLimits.maxEncodeOperations || encodingBytes + body.length > frameTransportLimits.maxEncodeBytes) {
      fail('encodeBudget', '待编码包体超过并发或字节预算。');
      throw terminalError();
    }
    encodingCount += 1;
    encodingBytes += body.length;
    const token = generation;
    const mode = threshold;
    const copy = Buffer.from(body);
    try {
      if (mode === null) return makeFrame(copy);
      if (copy.length < mode) return makeFrame(Buffer.concat([Buffer.from([0]), copy]));
      const compressed = await bounded(() => deflateBody(copy), token, deadline());
      if (terminal || generation !== token) throw terminalError();
      return makeFrame(Buffer.concat([varint(copy.length), compressed]));
    } catch (error) {
      if (!terminal) fail('packetEncodeFailed', '网络包体编码失败。', error);
      throw terminalError();
    } finally { encodingCount -= 1; encodingBytes -= copy.length; settleIdle(); }
  }

  /** @param {number|null} value */
  function setCompressionThreshold(value) {
    if (terminal) return false;
    if (!validThreshold(value)) { fail('invalidCompressionThreshold', '压缩阈值必须为空或为0至2147483647之间的整数。'); return false; }
    threshold = value;
    return true;
  }

  function endInput() {
    if (terminal || inputEnded) return;
    inputEnded = true;
    try { scanQueue(true); } catch (error) { fail('truncatedFrame', '输入结束时网络帧不完整。', error); return; }
    schedulePump();
  }

  /** @param {string} [reason] */
  function cancel(reason = 'cancelled') {
    return terminate(Object.freeze({ state: 'cancelled', code: typeof reason === 'string' && reason.length <= 128 ? reason : 'cancelled', error: null }));
  }

  /** @returns {Promise<Snapshot>} */
  function idle() {
    if (!processing && !scheduled && !encodingCount) return Promise.resolve(inspect());
    if (!idlePromise) idlePromise = new Promise(resolve => { resolveIdle = resolve; });
    return idlePromise;
  }

  /** @param {number} deadlineMonoMs @returns {Promise<Snapshot>} */
  function waitForNativeJobs(deadlineMonoMs) {
    if (typeof deadlineMonoMs !== 'number' || !Number.isFinite(deadlineMonoMs) || deadlineMonoMs < 0) return Promise.reject(new FrameTransportError('invalidNativeJobsDeadline', '原生作业收尾需要有限的绝对单调期限。'));
    if (!terminal) return Promise.reject(new FrameTransportError('nativeJobsOpen', '帧传输结束后才能等待原生作业收尾。'));
    if (nativeJobsWait) return nativeJobsWait.promise;
    /** @type {(snapshot:Snapshot)=>void} */ let resolve = () => {};
    /** @type {(error:unknown)=>void} */ let reject = () => {};
    const promise = new Promise(/** @param {(snapshot:Snapshot)=>void} done @param {(error:unknown)=>void} failed */ (done, failed) => { resolve = done; reject = failed; });
    /** @type {NativeJobsWait} */
    const wait = { deadlineMonoMs, promise, resolve, reject, finished: false, installing: false, checking: false, timerFired: false, pendingFailure: null, cancelTimer: () => {} };
    nativeJobsWait = wait;
    settleNativeJobs();
    if (!wait.finished) {
      try {
        wait.installing = true;
        const cancel = clock.scheduleAt(deadlineMonoMs, () => settleNativeJobs(true));
        if (typeof cancel !== 'function') throw new FrameTransportError('nativeJobsTimerFailed', '原生作业收尾计时器缺少释放端口。');
        wait.cancelTimer = cancel;
        wait.installing = false;
        if (wait.pendingFailure) finishNativeJobsWait(wait, wait.pendingFailure);
        else settleNativeJobs();
      } catch (error) {
        wait.installing = false;
        finishNativeJobsWait(wait, wait.pendingFailure ?? error);
      }
    }
    return promise;
  }

  return Object.freeze({ decode, nextReadSize, encode, setCompressionThreshold, endInput, cancel, idle, waitForNativeJobs, inspect });
}
