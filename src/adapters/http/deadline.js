import { HttpBoundaryError } from './requestPolicy.js';
/** 安装、回调和释放可能同步重入；发布结果前释放本次计时器并复核绝对期限。
 * @template T
 * @param {{clock:import('../../contracts/kernel.js').ClockPort,sample:()=>number,onFault:()=>void,deadline:number,timeout:()=>HttpBoundaryError,cleanup?:()=>void}} options */
export function createDeadlineLatch({ clock, sample, onFault, deadline, timeout, cleanup = () => {} }) {
  /** @type {(value:T)=>void} */ let resolve = () => {};
  /** @type {(error:unknown)=>void} */ let reject = () => {};
  const done = new Promise(/** @param {(value:T)=>void} accept */ (accept, fail) => { resolve = accept; reject = fail; });
  /** @type {{error:unknown,value:T|undefined}|null} */ let proposed = null;
  /** @type {()=>void} */ let cancelTimer = () => {};
  let installing = false, armed = false, settled = false, faulted = false;
  function clockError() { faulted = true; onFault(); return new HttpBoundaryError(503, 'clockUnavailable', '请求计时或资源释放服务不可用。'); }
  function commit() {
    if (settled || installing || !armed || proposed === null) return;
    settled = true;
    let error = proposed.error;
    const value = proposed.value;
    try { cleanup(); } catch { error = clockError(); }
    const cancel = cancelTimer; cancelTimer = () => {};
    try { cancel(); } catch { error = clockError(); }
    try {
      const current = sample();
      if (!Number.isFinite(current) || current < 0) error = clockError();
      else if (current >= deadline && !faulted && !(error instanceof HttpBoundaryError && error.code === 'clockUnavailable')) error = timeout();
    } catch { error = clockError(); }
    error === null ? resolve(/** @type {T} */ (value)) : reject(error);
  }
  /** @param {unknown} error @param {T} [value] */
  function finish(error, value) {
    if (settled || proposed !== null) return false;
    proposed = { error, value }; commit(); return true;
  }
  function arm() {
    if (armed || installing) throw new TypeError('请求期限不能重复安装。');
    installing = true;
    try {
      cancelTimer = clock.scheduleAt(deadline, () => {
        if (settled) return;
        try {
          const current = sample();
          if (!Number.isFinite(current) || current < 0 || current < deadline) finish(clockError());
          else finish(timeout());
        } catch { finish(clockError()); }
      });
    } catch {
      proposed = { error: clockError(), value: undefined };
    }
    installing = false; armed = true;
    if (proposed !== null) commit();
    else {
      try {
        const current = sample();
        if (!Number.isFinite(current) || current < 0) finish(clockError());
        else if (current >= deadline) finish(timeout());
      } catch { finish(clockError()); }
    }
  }
  return Object.freeze({ done, finish, arm });
}
/** 每个HTTP等待有自己的期限，不改变已登记执行及其原有期限。
 * @template T
 * @param {Promise<T>} promise
 * @param {{clock:import('../../contracts/kernel.js').ClockPort,sample:()=>number,onFault:()=>void,deadline:number,timeout:()=>HttpBoundaryError}} options */
export function awaitRequestDeadline(promise, options) {
  const latch = createDeadlineLatch(options);
  void promise.then(value => latch.finish(null, value), error => latch.finish(error));
  latch.arm(); return /** @type {Promise<T>} */ (latch.done);
}
