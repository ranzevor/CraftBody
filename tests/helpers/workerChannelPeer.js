import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWorkerEnvironment } from '../../src/contracts/worker-environment.js';

/** Public child_process.send batching bypasses supervisor serialization without replacing the actual worker.
 * @param {{projection:any,entry?:URL,legacyDeadline?:boolean}} options */
export async function startWorkerChannelPeer({ projection, entry = new URL('../../src/bootstrap/worker.js', import.meta.url), legacyDeadline = false }) {
  const workerRef = randomUUID(), hostRef = randomUUID(), botName = projection.bot.name;
  const child = fork(entry, [], { execPath: process.execPath, execArgv: [], env: createWorkerEnvironment(process.env, process.platform), windowsHide: true, serialization: 'json', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let sequence = 0, stderrBytes = 0;
  /** @type {any} */ let state = null;
  /** @type {Map<string,{resolve:(value:any)=>void,reject:(error:Error)=>void,timer:ReturnType<typeof setTimeout>}>} */ const pending = new Map();
  /** @type {(value?:void)=>void} */ let ready = () => {};
  /** @type {(error:Error)=>void} */ let rejectReady = () => {};
  const readiness = new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { ready = resolve; rejectReady = reject; });
  /** @type {(value:{code:number|null,signal:NodeJS.Signals|null})=>void} */ let finish = () => {};
  const done = new Promise(/** @param {(value:{code:number|null,signal:NodeJS.Signals|null})=>void} resolve */ resolve => { finish = resolve; });
  const startupTimer = setTimeout(() => { child.kill(); rejectReady(new Error('实际worker初始化超时。')); }, 15000);
  child.stderr?.on('data', (/** @type {Buffer} */ value) => { stderrBytes += value.length; if (stderrBytes > 65536) child.kill(); });
  child.on('message', (/** @type {any} */ value) => {
    if (value.workerRef !== workerRef) { child.kill(); return; }
    if (value.state) state = value.state;
    if (value.kind === 'ready') { clearTimeout(startupTimer); ready(); }
    if (value.kind === 'reply') {
      const request = pending.get(value.id); if (!request) return;
      pending.delete(value.id); clearTimeout(request.timer); request.resolve(value);
    }
  });
  child.on('error', error => { rejectReady(error); for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); });
  child.once('close', (code, signal) => {
    clearTimeout(startupTimer); rejectReady(new Error('实际worker在初始化前退出。'));
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('实际worker已退出。')); } pending.clear();
    finish({ code, signal });
  });
  child.send({ kind: 'initialize', workerRef, hostRef, botName, configuration: projection }, error => { if (error) rejectReady(error); });
  await readiness;
  /** @param {string} method @param {unknown} args @param {string} [grantRef] */
  function call(method, args, grantRef = hostRef) {
    const id = String(++sequence), session = state.session;
    const value = { kind: 'request', workerRef, botName, id, generation: [session.sessionRef, session.epoch, session.dimensionEpoch, session.executionGeneration].join(':'), grantRef, method, args,
      ...(!legacyDeadline ? { deadlineNanos: (process.hrtime.bigint() + 10000000000n).toString() } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('实际IPC调用超时。')); }, 10000);
      pending.set(id, { resolve, reject, timer });
      child.send(value, error => { if (error) { clearTimeout(timer); pending.delete(id); reject(error); } });
    });
  }
  /** @type {Promise<{code:number|null,signal:NodeJS.Signals|null}>|null} */ let disposal = null;
  return { call, inspect: () => ({ pid: child.pid, state, pending: pending.size, stderrBytes }),
    close() {
      if (disposal) return disposal;
      disposal = (async () => {
        if (child.exitCode !== null || child.signalCode !== null) return done;
        const guard = setTimeout(() => child.kill(), 5000);
        try { if (child.connected) await call('shutdown', {}); return await done; }
        finally { clearTimeout(guard); }
      })(); return disposal;
    }
  };
}
