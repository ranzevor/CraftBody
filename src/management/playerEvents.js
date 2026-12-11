import { WebAuthorizationError } from './webAuthorization.js';
import { EventStreamError } from '../application/eventStream.js';

/** @type {WeakMap<import('../contracts/player-application.js').PlayerApplicationPort,object>} */
const owners = new WeakMap();

/** 将玩家事件绑定到已经签发的Web身份；manager/developer/viewer不隐含player权限。
 * @param {{application:import('../contracts/player-application.js').PlayerApplicationPort,authorization:ReturnType<typeof import('./webAuthorization.js').createWebAuthorization>,identity:object}} options */
export function createAuthorizedPlayerEvents({ application, authorization, identity }) {
  authorization.requireRole(identity, 'player');
  const previous = owners.get(application);
  if (previous && previous !== identity) throw new WebAuthorizationError('forbidden');
  const events = application.events;
  if (!events && !application.asyncEvents) throw new EventStreamError('unavailable');
  /** @type {Set<()=>void>} */ const subscriptions = new Set();
  let disposed = false;
  /** @type {()=>void} */ let release = () => {};
  function dispose() {
    if (disposed) return; disposed = true;
    for (const close of [...subscriptions]) close();
    release(); release = () => {};
  }
  release = authorization.subscribe(identity, dispose);
  owners.set(application, identity);
  /** @param {readonly string[]|undefined} botNames */
  function scope(botNames) {
    authorization.requireRole(identity, 'player');
    if (disposed) throw new EventStreamError('closed');
    const selected = botNames ?? authorization.describe(identity).botNames;
    for (const botName of selected) authorization.requireRole(identity, 'player', botName);
    return selected;
  }
  /** @param {{cursor?:string,botNames?:readonly string[],signal?:AbortSignal,maxBuffered?:number}} [options] */
  function open({ cursor, botNames, signal, maxBuffered } = {}) {
    if (!events) throw new EventStreamError('unavailable');
    const selected = scope(botNames);
    const result = /** @type {NonNullable<typeof events>} */ (events).open({ subject: identity, botNames: selected, cursor, signal, maxBuffered });
    return adopt(result, selected);
  }
  /** @param {import('../contracts/player-application.js').PlayerEventConnection} result @param {readonly string[]} selected */
  function adopt(result, selected) {
    const original = result.subscription;
    try { scope(selected); }
    catch (error) { original?.close(); throw error; }
    if (!original) return result;
    function close() { original?.close(); subscriptions.delete(close); }
    subscriptions.add(close);
    const subscription = Object.freeze({
      async next() {
        scope(selected);
        try { const value = await /** @type {NonNullable<typeof original>} */ (original).next(); scope(selected); if (value.done) close(); return value; }
        catch (error) { close(); scope(selected); throw error; }
      },
      close,
      return() { close(); return Promise.resolve({ done: /** @type {const} */ (true), value: undefined }); },
      [Symbol.asyncIterator]() { return subscription; }
    });
    return Object.freeze({ ...result, subscription });
  }
  /** @param {{botNames?:readonly string[]}} [options] */
  function snapshot({ botNames } = {}) {
    if (!events) throw new EventStreamError('unavailable');
    const selected = scope(botNames), result = /** @type {NonNullable<typeof events>} */ (events).snapshot({ subject: identity, botNames: selected });
    scope(selected); return result;
  }
  /** @param {{cursor?:string,botNames?:readonly string[],signal?:AbortSignal,maxBuffered?:number}} [options] */
  async function openAsync(options = {}) {
    if (!application.asyncEvents) return open(options);
    const selected = scope(options.botNames);
    const result = await application.asyncEvents.open({ ...options, subject: identity, botNames: selected, checkpoint: () => { scope(selected); } });
    return adopt(result, selected);
  }
  return Object.freeze({ open, openAsync, snapshot, dispose });
}
