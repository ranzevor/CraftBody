import { randomUUID } from 'node:crypto';
import { decodeViewerWorkerMessage } from './workerWire.js';

/** 每实例只持有一个Bot的只读IPC及素材目录，Web授权在调用前核验。
 * @param {{worker:import('../contracts/worker-channel.js').WorkerBotClient,resources:Pick<import('../contracts/viewer.js').ViewerSource,'models'|'resource'>}} options */
export function createWorkerViewerSource({ worker, resources }) {
  let disposed = false;
  const lifetime = new AbortController();
  /** @type {Set<Promise<import('../contracts/viewer.js').ViewerStream>>} */ const openings = new Set();
  /** @type {Promise<Readonly<{status:string}>>|null} */ let disposal = null;
  /** @type {Set<()=>Promise<void>>} */ const subscriptions = new Set();
  /** @param {{signal:AbortSignal}} options @returns {Promise<import('../contracts/viewer.js').ViewerStream>} */
  async function openStream({ signal }) {
    if (disposed || signal.aborted) throw new DOMException('观看已关闭。', 'AbortError');
    const { revision } = await resources.models({ signal });
    if (disposed || signal.aborted) throw new DOMException('观看已关闭。', 'AbortError');
    const subscriptionRef = randomUUID();
    let closing = /** @type {Promise<void>|null} */ (null);
    function close() {
      if (closing) return closing;
      signal.removeEventListener('abort', abort);
      closing = worker.invoke('viewer.close', { subscriptionRef }, { timeoutMs: 3000 }).then(() => {}).finally(() => subscriptions.delete(close));
      return closing;
    }
    const abort = () => { void close().catch(() => {}); };
    subscriptions.add(close);
    try {
      await worker.invoke('viewer.open', { subscriptionRef, resourceRevision: revision }, { signal, timeoutMs: 3000 });
      if (signal.aborted || disposed) throw new DOMException('观看已关闭。', 'AbortError');
      signal.addEventListener('abort', abort, { once: true });
    } catch (error) { await close(); throw error; }
    return Object.freeze({ close, next: /** @returns {Promise<IteratorResult<import('../contracts/viewer.js').ViewerMessage>>} */ async () => {
      if (closing || signal.aborted || disposed) return { done: true, value: undefined };
      const result = await worker.invoke('viewer.next', { subscriptionRef }, { signal, timeoutMs: 3000 });
      if (result.done) { await close(); return { done: true, value: undefined }; }
      return { done: false, value: decodeViewerWorkerMessage(result.message) };
    } });
  }
  /** @param {{signal:AbortSignal}} options */
  function open({ signal }) {
    const operation = openStream({signal: AbortSignal.any([signal, lifetime.signal])});
    openings.add(operation);
    void operation.then(() => openings.delete(operation), () => openings.delete(operation));
    return operation;
  }
  function dispose() {
    if (disposal) return disposal;
    disposed = true;
    lifetime.abort();
    disposal = (async () => {
      const closing = Promise.allSettled([...subscriptions].map(close => close()));
      await Promise.allSettled([...openings]);
      const results = await closing;
      return Object.freeze({ status: results.some(result => result.status === 'rejected') ? 'failed' : 'closed' });
    })();
    return disposal;
  }
  return Object.freeze({ models: resources.models, resource: resources.resource, open, dispose });
}
