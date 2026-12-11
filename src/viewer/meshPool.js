/** @typedef {import('../contracts/viewer.js').ViewerMeshSection} Section */
/** @typedef {import('../contracts/viewer.js').ViewerBlockModel} Model */
/** @typedef {ReturnType<typeof import('./sectionMesh.js').meshViewerSection>} Mesh */
/** @typedef {{id:number,key:string,section:Section,models:readonly (readonly [number,Model])[],resolve:(value:Mesh)=>void,reject:(error:Error)=>void,settled:boolean}} Job */
/** @typedef {{worker:Worker,current:Job|null,timer:ReturnType<typeof setTimeout>|null,restarts:number}} Slot */

export class ViewerMeshPoolError extends Error {
  /** @param {string} code */
  constructor(code) { super('场景网格暂不可用。'); this.name = 'ViewerMeshPoolError'; this.code = code; }
}

/** @param {{size?:number,maxQueued?:number,createWorker?:()=>Worker}} [options] */
export function createViewerMeshPool({ size = 2, maxQueued = 512,
  createWorker = () => new Worker(new URL('./meshWorker.js', import.meta.url), { type: 'module' }) } = {}) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 4 || !Number.isSafeInteger(maxQueued) || maxQueued < 1 || maxQueued > 512) throw new TypeError('网格任务池配置无效。');
  /** @type {Map<string,Job>} */ const pending = new Map();
  /** @type {Slot[]} */ const slots = [];
  let closed = false, sequence = 0;
  /** @param {Job} job @param {string} code */
  function reject(job, code) { if (!job.settled) { job.settled = true; job.reject(new ViewerMeshPoolError(code)); } }
  function dispatch() {
    if (closed) return;
    for (const slot of slots) {
      if (slot.current || !pending.size) continue;
      const job = /** @type {Job} */ (pending.values().next().value); pending.delete(job.key); slot.current = job;
      slot.timer = setTimeout(() => failSlot(slot, 'meshTimeout'), 10000);
      try { slot.worker.postMessage({ schemaVersion: 1, type: 'mesh', id: job.id, section: job.section, models: job.models }); }
      catch { failSlot(slot, 'meshFailed'); }
    }
  }
  /** @param {Slot} slot @param {Worker} [worker] */
  function connect(slot, worker = createWorker()) {
    slot.worker = worker;
    worker.onmessage = event => {
      const job = slot.current, value = event.data;
      if (closed || slot.worker !== worker || !job || !value || value.schemaVersion !== 1 || value.id !== job.id) return;
      if (slot.timer !== null) clearTimeout(slot.timer); slot.timer = null; slot.current = null;
      if (!job.settled) {
        job.settled = true;
        if (value.type === 'mesh' && value.mesh) job.resolve(value.mesh);
        else job.reject(new ViewerMeshPoolError(typeof value.code === 'string' ? value.code : 'meshFailed'));
      }
      dispatch();
    };
    worker.onerror = () => { if (slot.worker === worker) failSlot(slot, 'workerFailed'); };
  }
  /** @param {Slot} slot @param {string} code */
  function failSlot(slot, code) {
    if (closed) return;
    if (slot.timer !== null) clearTimeout(slot.timer); slot.timer = null;
    if (slot.current) reject(slot.current, code); slot.current = null;
    slot.worker.onmessage = null; slot.worker.onerror = null; slot.worker.terminate();
    if (++slot.restarts > 2) { close('workerFailed'); return; }
    try { connect(slot); dispatch(); } catch { close('workerFailed'); }
  }
  /** @param {string} [code] */
  function close(code = 'closed') {
    if (closed) return; closed = true;
    for (const job of pending.values()) reject(job, code); pending.clear();
    for (const slot of slots) {
      if (slot.timer !== null) clearTimeout(slot.timer);
      if (slot.current) reject(slot.current, code);
      slot.worker.onmessage = null; slot.worker.onerror = null; slot.worker.terminate(); slot.current = null; slot.timer = null;
    }
  }
  try {
    for (let index = 0; index < size; index++) {
      const slot = /** @type {Slot} */ ({ worker: createWorker(), current: null, timer: null, restarts: 0 }); slots.push(slot); connect(slot, slot.worker);
    }
  } catch (error) { close('workerFailed'); throw error; }
  return Object.freeze({
    /** @param {string} key @param {Section} section @param {readonly (readonly [number,Model])[]} models */
    run(key, section, models) {
      if (closed) return Promise.reject(new ViewerMeshPoolError('closed'));
      const previous = pending.get(key); if (previous) { reject(previous, 'replaced'); pending.delete(key); }
      for (const slot of slots) if (slot.current?.key === key) reject(slot.current, 'replaced');
      if (pending.size >= maxQueued || sequence === Number.MAX_SAFE_INTEGER) return Promise.reject(new ViewerMeshPoolError('capacity'));
      const result = new Promise(/** @param {(value:Mesh)=>void} resolve */ (resolve, rejectJob) => {
        pending.set(key, { id: ++sequence, key, section, models, resolve, reject: rejectJob, settled: false });
      });
      dispatch(); return result;
    },
    /** @param {string} key */
    cancel(key) {
      const job = pending.get(key); if (job) { reject(job, 'cancelled'); pending.delete(key); }
      for (const slot of slots) if (slot.current?.key === key) reject(slot.current, 'cancelled');
    }, close,
    inspect: () => Object.freeze({ closed, pending: pending.size, active: slots.filter(slot => slot.current !== null).length })
  });
}
