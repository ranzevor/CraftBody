import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { workerJson, workerFields, workerRef, workerRequestId, workerGeneration, workerMethods, workerChannelLimits, WorkerChannelError } from '../contracts/worker-channel.js';
import { createWorkerEnvironment } from '../contracts/worker-environment.js';

/** @typedef {Readonly<{status:'closed'|'failed'|'timeout',exited:boolean,forced:boolean,exitCode:number|null,signal:string|null,pendingRequests:number,pendingTimers:number}>} WorkerExit */
/** 私有IPC只连接本监督器创建的进程；不接受外部入口或任意模块路径。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,environment:Readonly<Record<string,string|undefined>>,maxBots:number,startupTimeoutMs:number,shutdownTimeoutMs:number,onIssue?:(issue:Readonly<{botName:string,code:string}>)=>unknown}} options */
export function createWorkerSupervisor({ clock, environment, maxBots, startupTimeoutMs, shutdownTimeoutMs, onIssue = () => {} }) {
  if (!Number.isSafeInteger(maxBots) || maxBots < 1 || maxBots > 64 || ![startupTimeoutMs, shutdownTimeoutMs].every(n => Number.isSafeInteger(n) && n >= 1000 && n <= 120000)) throw new RangeError('工作进程限制无效。');
  const childEnvironment = createWorkerEnvironment(environment, process.platform);
  /** @type {Map<string,any>} */ const workers = new Map();
  let closing = false, previousNow = -Infinity;
  function sample() {
    let now;
    try { now = clock.nowMonoMs(); } catch { throw new WorkerChannelError('workerClockFailure'); }
    if (!Number.isFinite(now) || now < 0 || now < previousNow) throw new WorkerChannelError('workerClockFailure');
    previousNow = now; return now;
  }
  /** @type {Promise<readonly WorkerExit[]>|null} */ let disposal = null;
  /** @param {string} botName @param {string} code */
  function issue(botName, code) { try { Promise.resolve(onIssue(Object.freeze({ botName, code }))).catch(() => {}); } catch {} }
  /** @param {unknown} projection @param {{signal?:AbortSignal}} [options] */
  async function start(projection, { signal } = {}) {
    const configuration = workerJson(projection), name = configuration?.bot?.name;
    if (closing || typeof name !== 'string' || name.length < 1 || name.length > 64) throw new WorkerChannelError('workerConfiguration');
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('工作进程取消端口无效。');
    if (signal?.aborted) throw new WorkerChannelError('cancelled');
    if (workers.has(name) || workers.size >= maxBots) throw new WorkerChannelError('workerCapacity');
    const startupDeadline = sample() + startupTimeoutMs;
    const workerId = randomUUID(), hostRef = randomUUID();
    const child = fork(new URL('../bootstrap/worker.js', import.meta.url), [], {
      execPath: process.execPath, execArgv: [], env: childEnvironment, serialization: 'json',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true
    });
    /** @type {Map<string,{resolve:(value:any)=>void,reject:(error:Error)=>void,cancel:()=>void,signal?:AbortSignal,abort:()=>void,deadline:number,nativeDeadlineNanos:bigint,method:string}>} */ const pending = new Map();
    /** @type {any} */ let state = null;
    /** @type {any} */ let acknowledgement = null;
    const shutdownOwner = Object.freeze({});
    let sequence = 0;
    let unexpectedExit=false;
    let started = false, stopping = false, exited = false, forced = false, timedOut = false, fault = false, fatalCode = 'workerUnavailable', stderrBytes = 0, bufferedBytes = 0, sending = false;
    /** @type {{value:any,bytes:number,guard:()=>boolean,onSend:()=>void,onDrop:()=>void}[]} */ const outgoing = [];
    /** @type {Set<()=>void>} */ const timers = new Set();
    /** @type {number|null} */ let closeDeadline = null;
    /** @type {ReturnType<typeof setTimeout>|null} */ let emergencyTimer = null;
    /** @param {number} deadline @param {()=>void} callback */
    function installTimer(deadline, callback) {
      let requested = false, released = false, releasing = false;
      /** @type {(()=>void)|null} */ let handle = null;
      function cancel() {
        requested = true;
        if (typeof handle === 'function' && !released && !releasing) {
          releasing = true;
          try {
            const result = /** @type {unknown} */ (handle());
            if (result && (typeof result === 'object' || typeof result === 'function') && typeof /** @type {any} */ (result).then === 'function') {
              void Promise.resolve(result).catch(() => {});
              throw new WorkerChannelError('workerClockFailure');
            }
            released = true; timers.delete(cancel);
          } finally { releasing = false; }
        }
      }
      timers.add(cancel);
      try {
        handle = clock.scheduleAt(deadline, () => {
          try { cancel(); callback(); } catch { terminate('workerClockFailure'); }
        });
        if (typeof handle !== 'function') throw new WorkerChannelError('workerClockFailure');
        if (requested) cancel();
        return cancel;
      } catch (error) { throw error; }
    }
    /** @type {(value:WorkerExit)=>void} */ let complete = () => {};
    const done = new Promise(/** @param {(value:WorkerExit)=>void} resolve */ resolve => { complete = resolve; });
    /** @type {(value?:void)=>void} */ let ready = () => {};
    /** @type {(error:Error)=>void} */ let rejectReady = () => {};
    const readiness = new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { ready = resolve; rejectReady = reject; });
    /** @type {Promise<WorkerExit>|null} */ let closingResult = null;
    let completed = false;
    /** @param {string} code @param {boolean} [uncertain] */
    function rejectPending(code, uncertain = true) {
      for (const [id, entry] of pending) {
        try { entry.cancel(); } catch { fault = true; }
        entry.signal?.removeEventListener('abort', entry.abort); entry.reject(new WorkerChannelError(code, uncertain, id));
      }
      pending.clear();
    }
    function finish() {
      if (completed) return;
      completed = true;
      for (const cancel of [...timers]) { try { cancel(); } catch { fault = true; } }
      if (timers.size) fault = true;
      if (emergencyTimer) { clearTimeout(emergencyTimer); emergencyTimer = null; }
      if (closeDeadline !== null) { try { if (sample() >= closeDeadline) timedOut = true; } catch { fault = true; } }
      signal?.removeEventListener('abort', startupAbort);
      complete(Object.freeze({ status: !exited || timedOut ? 'timeout' : fault || !acknowledgement || acknowledgement.status !== 'closed' || child.exitCode !== 0 ? 'failed' : 'closed',
        exited, forced, exitCode: child.exitCode, signal: child.signalCode, pendingRequests: pending.size, pendingTimers: timers.size }));
    }
    /** @param {string} code */
    function terminate(code) {
      if (!fault) fatalCode = code;
      timedOut ||= code === 'workerShutdownTimeout' || code === 'workerStartupTimeout';
      fault = true; stopping = true; issue(name, code);
      rejectReady(new WorkerChannelError(code)); rejectPending(code);
      for (const queued of outgoing.splice(0)) bufferedBytes -= queued.bytes;
      if (!exited && !emergencyTimer) emergencyTimer = setTimeout(finish, Math.min(1000, shutdownTimeoutMs));
      if (!exited && !forced) { forced = true; try { child.kill(); } catch { issue(name, 'workerTerminationUnconfirmed'); } }
    }
    function pump() {
      if (sending || !outgoing.length || exited || !child.connected) return;
      const entry = outgoing.shift(); if (!entry) return;
      try {
        if (!entry.guard()) { bufferedBytes -= entry.bytes; entry.onDrop(); pump(); return; }
      } catch { bufferedBytes -= entry.bytes; terminate('workerClockFailure'); return; }
      sending = true;
      try {
        entry.onSend();
        child.send(entry.value, error => {
          sending = false; bufferedBytes -= entry.bytes;
          if (error) { terminate('workerSendFailed'); return; }
          pump();
        });
      } catch { sending = false; bufferedBytes -= entry.bytes; terminate('workerSendFailed'); }
    }
    /** @param {any} value @param {()=>boolean} [guard] @param {()=>void} [onSend] @param {()=>void} [onDrop] */
    function send(value, guard = () => true, onSend = () => {}, onDrop = () => {}) {
      const copy = workerJson(value), bytes = Buffer.byteLength(JSON.stringify(copy));
      if (exited || !child.connected || bufferedBytes + bytes > workerChannelLimits.bufferedBytes) throw new WorkerChannelError('workerSendCapacity', true);
      outgoing.push({ value: copy, bytes, guard, onSend, onDrop }); bufferedBytes += bytes; pump();
    }
    /** @param {any} value */
    function update(value) { workerGeneration(value); state = value; }
    /** @param {unknown} raw */
    function message(raw) {
      try {
        const value = workerJson(raw);
        if (value.workerRef !== workerId) throw new Error('worker identity');
        if (value.kind === 'ready') {
          workerFields(value, ['kind', 'workerRef', 'botName', 'state']);
          if (started || stopping || value.botName !== name) throw new Error('worker readiness');
          if (sample() >= startupDeadline) { terminate('workerStartupTimeout'); return; }
          update(value.state); started = true; ready(); return;
        }
        if (value.kind === 'state') {
          workerFields(value, ['kind', 'workerRef', 'state']); if (!started) throw new Error('worker state');
          update(value.state); return;
        }
        if (value.kind === 'issue') {
          workerFields(value, ['kind', 'workerRef', 'code']);
          if (typeof value.code !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(value.code)) throw new Error('worker issue');
          issue(name, value.code); return;
        }
        workerFields(value, ['kind', 'workerRef', 'id', 'ok', 'data', 'error', 'state']);
        if (value.kind !== 'reply' || !workerRequestId(value.id) || typeof value.ok !== 'boolean' || !started) throw new Error('worker reply');
        const entry = pending.get(value.id); if (!entry) return;
        if (!value.ok && (!value.error || typeof value.error.code !== 'string' || typeof value.error.uncertain !== 'boolean' || typeof value.error.message !== 'string' || value.error.message.length > 512)) throw new Error('worker error');
        update(value.state);
        if (value.ok && entry.method === 'shutdown') acknowledgement = value.data;
        if (sample() >= entry.deadline || process.hrtime.bigint() >= entry.nativeDeadlineNanos) { entry.abort(); return; }
        entry.cancel(); pending.delete(value.id); entry.signal?.removeEventListener('abort', entry.abort);
        if (value.ok) entry.resolve(value.data);
        else {
          entry.reject(new WorkerChannelError(value.error.code, value.error.uncertain, value.error.uncertain ? value.id : null, value.error.message));
        }
      } catch (error) { terminate(error instanceof WorkerChannelError && error.code === 'workerClockFailure' ? 'workerClockFailure' : 'workerProtocolError'); }
    }
    child.on('message', message);
    child.once('error', () => { terminate('workerProcessError'); });
    child.stderr?.on('data', (/** @type {Buffer} */ bytes) => { stderrBytes += bytes.length; if (stderrBytes > 65536) terminate('workerDiagnosticCapacity'); });
    child.once('close', () => {
      unexpectedExit=started&&!closing&&!stopping&&!forced&&!timedOut&&!fault&&!acknowledgement;
      exited = true; stopping = true; bufferedBytes = 0; outgoing.length = 0;
      if (!acknowledgement) { fault = true; fatalCode = 'workerExited'; }
      rejectReady(new WorkerChannelError(fatalCode)); rejectPending(fatalCode);
      if (workers.get(name)?.workerRef === workerId) workers.delete(name);
      finish();
    });
    /** @param {string} method @param {unknown} args @param {{signal?:AbortSignal,timeoutMs?:number,grantRef?:string,deadlineNanos?:bigint}} [options] @param {object|null} [ownerIdentity] */
    function invoke(method, args, { signal: requestSignal, timeoutMs = 120000, grantRef = hostRef, deadlineNanos: callerDeadline } = {}, ownerIdentity = null) {
      if (!workerMethods.includes(method) || !workerRef(grantRef) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) return Promise.reject(new WorkerChannelError('workerRequest'));
      const internalShutdown = method === 'shutdown' && ownerIdentity === shutdownOwner;
      if (!internalShutdown && (closingResult || stopping)) return Promise.reject(new WorkerChannelError('workerClosing'));
      if (method === 'shutdown' && !internalShutdown) return Promise.reject(new WorkerChannelError('workerRequest'));
      if (!started || fault || exited || pending.size >= workerChannelLimits.pending) return Promise.reject(new WorkerChannelError(fault ? fatalCode : 'workerCapacity'));
      if (requestSignal !== undefined && !(requestSignal instanceof AbortSignal)) return Promise.reject(new TypeError('调用取消端口无效。'));
      if (requestSignal?.aborted) return Promise.reject(new WorkerChannelError('cancelled'));
      const id = String(++sequence), generation = workerGeneration(state);
      const nativeStarted = process.hrtime.bigint(), defaultNativeDeadline = nativeStarted + BigInt(timeoutMs * 1000000);
      if (callerDeadline !== undefined && (typeof callerDeadline !== 'bigint' || callerDeadline <= 0n)) return Promise.reject(new WorkerChannelError('workerRequest'));
      const nativeDeadlineNanos = callerDeadline !== undefined && callerDeadline < defaultNativeDeadline ? callerDeadline : defaultNativeDeadline;
      if (nativeStarted >= nativeDeadlineNanos) return Promise.reject(new WorkerChannelError('workerRequestTimeout'));
      const deadline = sample() + Math.min(timeoutMs, Number(nativeDeadlineNanos - nativeStarted) / 1000000);
      const deadlineNanos = nativeDeadlineNanos.toString();
      const value = workerJson({ kind: 'request', workerRef: workerId, botName: name, id, generation, grantRef, method, args, deadlineNanos });
      return new Promise((resolve, reject) => {
        let submitted = false;
        const abort = () => {
          if (!pending.has(id)) return;
          pending.delete(id); try { entry.cancel(); } catch { fault = true; }
          requestSignal?.removeEventListener('abort', abort);
          if (submitted && !['shutdown', 'player.close', 'player.cancel', 'management.close'].includes(method)) { try { send({ kind: 'cancel', workerRef: workerId, id }); } catch {} }
          reject(new WorkerChannelError(requestSignal?.aborted ? 'cancelled' : 'workerRequestTimeout', submitted, id));
        };
        const entry = { resolve, reject, cancel: () => {}, signal: requestSignal, abort, deadline, nativeDeadlineNanos, method }; pending.set(id, entry);
        try {
          entry.cancel = installTimer(deadline, () => {
            if (sample() < deadline) { terminate('workerClockFailure'); return; }
            abort();
          });
          if (pending.get(id) !== entry) { entry.cancel(); return; }
          requestSignal?.addEventListener('abort', abort, { once: true });
          if (requestSignal?.aborted || sample() >= deadline || process.hrtime.bigint() >= nativeDeadlineNanos) { abort(); return; }
          send(value, () => pending.get(id) === entry && !fault && !exited && (internalShutdown || !stopping && !closingResult) && sample() < deadline && process.hrtime.bigint() < nativeDeadlineNanos, () => { submitted = true; }, abort);
        } catch (error) {
          if (error instanceof WorkerChannelError && error.code === 'workerClockFailure') terminate('workerClockFailure');
          pending.delete(id); try { entry.cancel(); } catch { terminate('workerClockFailure'); }
          requestSignal?.removeEventListener('abort', abort); reject(error);
        }
      });
    }
    function startupAbort() { terminate('workerStartupCancelled'); }
    const client = Object.freeze({ workerRef: workerId, name, username: configuration.bot.username, done, invoke,
      inspect: () => Object.freeze({ workerRef: workerId, pid: child.pid ?? null, started, stopping, exited, unexpectedExit, forced, fault, pendingRequests: pending.size, pendingTimers: timers.size, bufferedBytes, stderrBytes, state }),
      /** 首期限固定；到期不以kill调用当退出确认。 @param {number} [deadlineMonoMs] */
      dispose(deadlineMonoMs) {
        if (closingResult) return closingResult;
        closingResult = done; stopping = true;
        if (exited) return done;
        try {
          const now = sample(); closeDeadline = deadlineMonoMs ?? now + shutdownTimeoutMs;
          const remaining = closeDeadline - now;
          if (!Number.isFinite(closeDeadline) || remaining <= 0) { terminate('workerShutdownTimeout'); finish(); return done; }
          rejectPending('workerClosing');
          if (started && !fault) {
            void invoke('shutdown', {}, { timeoutMs: Math.min(120000, Math.max(1, Math.floor(remaining))) }, shutdownOwner).then(value => { acknowledgement = value; }, () => { fault = true; });
          } else if (!started) terminate('workerStartupCancelled');
          stopping = true;
          installTimer(Math.max(sample(), closeDeadline - 50), () => { if (!exited) terminate('workerShutdownTimeout'); });
          if (completed) return done;
          installTimer(closeDeadline, () => { if (!exited) { terminate('workerShutdownTimeout'); finish(); } });
        } catch { terminate('workerClockFailure'); }
        return done;
      }
    });
    workers.set(name, client);
    try {
      const cancel = installTimer(startupDeadline, () => {
        if (sample() < startupDeadline) { terminate('workerClockFailure'); return; }
        terminate('workerStartupTimeout');
      });
      signal?.addEventListener('abort', startupAbort, { once: true });
      if (signal?.aborted) startupAbort();
      else if (stopping || sample() >= startupDeadline) terminate('workerStartupTimeout');
      else send({ kind: 'initialize', workerRef: workerId, hostRef, botName: name, configuration }, () => !stopping && sample() < startupDeadline, () => {}, () => terminate('workerStartupTimeout'));
      await readiness; cancel(); signal?.removeEventListener('abort', startupAbort);
      if (sample() >= startupDeadline || signal?.aborted) { terminate(signal?.aborted ? 'workerStartupCancelled' : 'workerStartupTimeout'); throw new WorkerChannelError(fatalCode); }
      return client;
    } catch (error) { await client.dispose(); throw error; }
  }
  return Object.freeze({ start,
    inspect: () => Object.freeze({ closing, active: workers.size, workers: Object.freeze([...workers.values()].map(value => value.inspect())) }),
    /** @param {number} [deadlineMonoMs] */
    dispose(deadlineMonoMs) {
      if (disposal) return disposal; closing = true;
      /** @type {(value:readonly WorkerExit[])=>void} */ let resolve = () => {};
      disposal = new Promise(done => { resolve = done; });
      let deadline; try { deadline = deadlineMonoMs ?? sample() + shutdownTimeoutMs; } catch { deadline = undefined; }
      void Promise.all([...workers.values()].map(value => value.dispose(deadline))).then(resolve);
      return disposal;
    }
  });
}
