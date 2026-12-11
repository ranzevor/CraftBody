import { EventStreamError } from './eventStream.js';

/** worker只转交现有application的事件；每个句柄绑定签发该应用的对象，不建立第二条业务流。
 * @param {{maxSubscriptions?:number,pollMs?:number}} [options] */
export function createWorkerEventSubscriptions({ maxSubscriptions = 64, pollMs = 10000 } = {}) {
  /** @typedef {{owner:object,subscription:import('../contracts/player-application.js').PlayerEventSubscription,read:Promise<any>|null,busy:boolean}} Entry */
  /** @type {Map<string,Entry>} */ const entries = new Map();
  /** @param {object} owner @param {string} ref */
  function close(owner, ref) {
    const entry = entries.get(ref);
    if (!entry) return { closed: false };
    if (entry.owner !== owner) throw new EventStreamError('forbidden');
    entries.delete(ref); entry.subscription.close(); return { closed: true };
  }
  /** @param {object} owner */
  function closeOwner(owner) { for (const [ref, entry] of entries) if (entry.owner === owner) close(owner, ref); }
  return Object.freeze({
    /** @param {object} owner @param {import('../contracts/player-application.js').PlayerEventsPort} events @param {string} ref @param {string|null} cursor */
    open(owner, events, ref, cursor) {
      if (entries.has(ref)) throw new EventStreamError('conflict');
      if (entries.size >= maxSubscriptions) throw new EventStreamError('capacity');
      const { subscription, ...initial } = events.open({ subject: owner, ...(cursor === null ? {} : { cursor }), maxBuffered: 128 });
      if (subscription) entries.set(ref, { owner, subscription, read: null, busy: false });
      return { ...initial, active: subscription !== null };
    },
    /** @param {object} owner @param {string} ref @param {AbortSignal} signal */
    async next(owner, ref, signal) {
      const entry = entries.get(ref);
      if (!entry || entry.owner !== owner) throw new EventStreamError('forbidden');
      if (entry.busy) throw new EventStreamError('concurrentRead');
      if (signal.aborted) { close(owner, ref); throw new EventStreamError('cancelled'); }
      entry.busy = true;
      let timer;
      /** @type {()=>void} */ let aborted = () => {};
      try {
        entry.read ??= entry.subscription.next().then(value => ({ kind: 'read', value }), error => ({ kind: 'error', error }));
        const idle = new Promise(resolve => { timer = setTimeout(() => resolve({ kind: 'idle' }), pollMs); });
        const cancelled = new Promise(resolve => { aborted = () => resolve({ kind: 'cancelled' }); signal.addEventListener('abort', aborted, { once: true }); if (signal.aborted) aborted(); });
        const result = await Promise.race([entry.read, idle, cancelled]);
        if (signal.aborted || result.kind === 'cancelled') { close(owner, ref); throw new EventStreamError('cancelled'); }
        if (result.kind === 'idle') return { status: 'idle' };
        entry.read = null;
        if (result.kind === 'error') {
          close(owner, ref);
          if (result.error instanceof EventStreamError && result.error.code === 'recoveryRequired') return result.error.recovery;
          throw result.error;
        }
        if (result.value.done) { close(owner, ref); return { status: 'closed' }; }
        return { status: 'event', event: result.value.value };
      } finally { clearTimeout(timer); signal.removeEventListener('abort', aborted); entry.busy = false; }
    },
    close, closeOwner,
    dispose() { for (const [ref, entry] of entries) close(entry.owner, ref); },
    inspect: () => Object.freeze({ subscriptions: entries.size, pendingReads: [...entries.values()].filter(entry => entry.busy).length })
  });
}
