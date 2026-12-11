import { performance } from 'node:perf_hooks';
const systemMonoMs = () => performance.now();

/** @param {{readMonoMs?:()=>number}} [options] */
export function createMonotonicClock({ readMonoMs = systemMonoMs } = {}) {
  let previous = -Infinity;
  let closed = false;
  /** @type {Set<()=>void>} */
  const cancellations = new Set();
  function nowMonoMs() {
    const now = readMonoMs();
    if (!Number.isFinite(now) || now < 0 || now < previous) throw new RangeError('单调时钟值无效或倒退。');
    previous = now;
    return now;
  }
  /** @param {number} deadlineMonoMs @param {()=>void} callback */
  function scheduleAt(deadlineMonoMs, callback) {
    if (closed) throw new Error('时钟已关闭。');
    if (!Number.isFinite(deadlineMonoMs) || deadlineMonoMs < 0 || typeof callback !== 'function') throw new TypeError('计时任务参数无效。');
    let active = true;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    function cancel() {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      cancellations.delete(cancel);
    }
    function arm() {
      if (!active) return;
      const remaining = deadlineMonoMs - nowMonoMs();
      timer = setTimeout(() => {
        if (!active) return;
        if (nowMonoMs() < deadlineMonoMs) { arm(); return; }
        cancel();
        callback();
      }, Math.min(2147483647, Math.max(0, Math.ceil(remaining))));
    }
    cancellations.add(cancel);
    try { arm(); } catch (error) { cancel(); throw error; }
    return cancel;
  }
  /** @param {number} deadlineMonoMs @param {AbortSignal} [signal] */
  function waitUntil(deadlineMonoMs, signal) {
    return new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => {
      if (closed || signal?.aborted) { reject(new DOMException('等待已取消。', 'AbortError')); return; }
      /** @type {()=>void} */
      let cancelTimer = () => {};
      const abort = () => finish(new DOMException('等待已取消。', 'AbortError'));
      const closeWait = () => finish(new DOMException('时钟已关闭。', 'AbortError'));
      /** @param {unknown} [error] */
      function finish(error) {
        cancelTimer();
        cancellations.delete(closeWait);
        signal?.removeEventListener('abort', abort);
        error === undefined ? resolve() : reject(error);
      }
      try {
        cancelTimer = scheduleAt(deadlineMonoMs, () => finish());
        cancellations.add(closeWait);
        signal?.addEventListener('abort', abort, {once:true});
        if (signal?.aborted) abort();
      } catch (error) { finish(error); }
    });
  }
  function dispose() {
    if (closed) return;
    closed = true;
    for (const cancel of [...cancellations]) cancel();
  }
  return Object.freeze({nowMonoMs, scheduleAt, waitUntil, dispose,
    ...(readMonoMs === systemMonoMs ? { nowNativeNanos: () => process.hrtime.bigint() } : {}) });
}
