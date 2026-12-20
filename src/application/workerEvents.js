import { currentWorker } from '../contracts/worker-channel.js';
import { validNotice } from '../contracts/notification-rules.js';
import { randomUUID } from 'node:crypto';
import { matchesWorkerEventRole } from './workerEventSubscriptions.js';
import { EventStreamError } from './eventStream.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';

/** 异步IPC桥只复用该玩家应用的绑定和worker游标；每次打开选择一个Bot。
 * @param {{workers:ReadonlyMap<string,import('../contracts/worker-channel.js').WorkerRoute>,roleByName:ReadonlyMap<string,string>,binding:(worker:import('../contracts/worker-channel.js').WorkerBotClient)=>{ref:string,opening:Promise<unknown>},signal:AbortSignal,cleanupTimeoutMs:number}} options */
export function createWorkerPlayerEvents({ workers, roleByName, binding, signal, cleanupTimeoutMs }) {
  /** @type {Set<()=>void>} */ const subscriptions = new Set();
  /** @type {Set<Promise<unknown>>} */ const closing = new Set();
  let disposed = false, cleanupFailed = false;
  /** @type {WeakMap<object,string>} */const issuedRoles=new WeakMap();
  /** @param {any} value @param {string} name @param {object} grant */
  function project(value, name,grant) {
    const copy = /** @type {any} */ (structuredClone(snapshotBoundedJson(value))), roleRef = roleByName.get(name);
    const issued=issuedRoles.get(grant)??copy.snapshot?.roles?.[0]?.roleRef;
    if(!matchesWorkerEventRole(copy,issued))throw new EventStreamError('unavailable');
    if (copy.snapshot) {
      if (!Array.isArray(copy.snapshot.roles) || copy.snapshot.roles.length !== 1 || copy.snapshot.roles[0].name !== name ||
          !Array.isArray(copy.snapshot.operations) || copy.snapshot.operations.length !== 1) throw new EventStreamError('unavailable');
      issuedRoles.set(grant,issued);
      copy.snapshot.roles[0].roleRef = roleRef; copy.snapshot.operations[0].roleRef = roleRef;
    }
    if (copy.event) {
      if (!['ACTION_STARTED', 'ACTION_SETTLED', 'BOT_LIFECYCLE', 'WORLD_NOTICE'].includes(copy.event.type) || copy.event.data?.role?.name !== name || typeof copy.event.cursor !== 'string') throw new EventStreamError('unavailable');
      if(copy.event.type==='WORLD_NOTICE'){
        if(!validNotice(copy.event.data.notice))throw new EventStreamError('unavailable');
        copy.event={type:'WORLD_NOTICE',cursor:copy.event.cursor,data:{role:{name,roleRef},notice:copy.event.data.notice}};
      }else copy.event.data.role.roleRef = roleRef;
    }
    return copy;
  }
  /** @param {{cursor?:string,botNames?:readonly string[],subject?:object,signal?:AbortSignal,maxBuffered?:number,checkpoint?:()=>void}} [options] */
  async function open({ cursor, botNames, signal: requestSignal, maxBuffered, checkpoint = () => {} } = {}) {
    checkpoint();
    if (disposed || signal.aborted || requestSignal?.aborted) throw new EventStreamError('closed');
    if (!Array.isArray(botNames) || botNames.length !== 1 || !roleByName.has(botNames[0]) || maxBuffered !== undefined && maxBuffered !== 128) throw new EventStreamError('forbidden');
    const name=botNames[0],route=workers.get(name);
    if(!route)throw new EventStreamError('forbidden');
    const worker=currentWorker(route),owned = binding(worker), ref = randomUUID();
    await owned.opening; checkpoint();
    if (disposed || signal.aborted || requestSignal?.aborted) throw new EventStreamError('closed');
    const controller = new AbortController(), combined = AbortSignal.any([signal, controller.signal, ...(requestSignal ? [requestSignal] : [])]);
    let ended = false, reading = false;
    function close() {
      if (ended) return; ended = true; subscriptions.delete(close); combined.removeEventListener('abort', close); controller.abort();
      if (!worker.inspect().exited && !worker.inspect().stopping) {
        const work = worker.invoke('events.close', { subscriptionRef: ref }, { grantRef: owned.ref, timeoutMs: cleanupTimeoutMs });
        closing.add(work); void work.catch(() => { cleanupFailed = true; }).finally(() => closing.delete(work));
      }
    }
    subscriptions.add(close); combined.addEventListener('abort', close, { once: true });
    try {
      const initial = project(await worker.invoke('events.open', { subscriptionRef: ref, cursor: cursor ?? null }, { grantRef: owned.ref, signal: combined }), name,owned);
      checkpoint();
      if (ended || combined.aborted || disposed || currentWorker(route)!==worker) throw new EventStreamError('closed');
      if (!initial.active) { close(); const { active: _active, ...result } = initial; return { ...result, subscription: null }; }
      const subscription = Object.freeze({
        /** @returns {Promise<IteratorResult<import('../contracts/player-application.js').PlayerBusinessEvent>>} */
        async next() {
          if (ended) return { done: true, value: undefined };
          if (reading) throw new EventStreamError('concurrentRead');
          reading = true;
          try {
            while (!ended) {
              checkpoint();
              const value = project(await worker.invoke('events.next', { subscriptionRef: ref }, { grantRef: owned.ref, signal: combined, timeoutMs: 15000 }), name,owned);
              checkpoint();
              if (ended || combined.aborted) return { done: true, value: undefined };
              if(currentWorker(route)!==worker)throw new EventStreamError('recoveryRequired');
              if (value.status === 'idle') continue;
              if (value.status === 'event') return { done: false, value: value.event };
              if (value.status === 'recovery') throw new EventStreamError('recoveryRequired', value);
              if (value.status !== 'closed') throw new EventStreamError('unavailable');
              close();
            }
            return { done: true, value: undefined };
          } catch (error) { const wasClosed = ended; close(); if (wasClosed) return { done: true, value: undefined }; throw error; }
          finally { reading = false; }
        }, close,
        return() { close(); return Promise.resolve({ done: /** @type {const} */ (true), value: undefined }); },
        [Symbol.asyncIterator]() { return subscription; }
      });
      const { active: _active, ...result } = initial;
      return { ...result, subscription };
    } catch (error) { close(); throw error; }
  }
  return Object.freeze({ open,
    async dispose() { disposed = true; for (const close of [...subscriptions]) close(); const results = await Promise.allSettled([...closing]); return { status: cleanupFailed || results.some(result => result.status === 'rejected') ? 'failed' : 'closed' }; }
  });
}
