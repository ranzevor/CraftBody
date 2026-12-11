import { createViewerState } from '../src/viewer/viewerState.js';

/** @typedef {import('../src/viewer/viewerState.js').State} State */
/** @param {{origin:string,botName:string,resourceRevision:string,authorize:()=>Promise<string>,onSnapshot:(state:State|null)=>void,onState:(state:string)=>void,onEffects?:(effects:readonly any[])=>void,onResourceChange?:()=>void,socketFactory?:(url:string,protocol:string)=>WebSocket,schedule?:(callback:()=>void,delay:number)=>unknown,cancel?:(handle:unknown)=>void}} options */
export function createViewerConnection({ origin, botName, resourceRevision, authorize, onSnapshot, onState,
  onEffects = () => {}, onResourceChange = () => {}, socketFactory = (url, protocol) => new WebSocket(url, protocol),
  schedule = (callback, delay) => setTimeout(callback, delay), cancel = handle => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle)) }) {
  const url = new URL('/api/viewer', origin);
  if (!['http:', 'https:'].includes(url.protocol) || !botName || botName.length > 64 || /[\u0000-\u001f\u007f]/.test(botName)) throw new TypeError('观看连接参数无效。');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const state = createViewerState();
  let closed = false, started = false, generation = 0, retries = 0, pingSequence = 0;
  /** @type {WebSocket|null} */ let socket = null;
  /** @type {unknown} */ let reconnectTimer = null;
  /** @type {unknown} */ let openingTimer = null;
  /** @type {unknown} */ let heartbeatTimer = null;
  function release() {
    for (const timer of [openingTimer, heartbeatTimer]) if (timer !== null) cancel(timer);
    openingTimer = null; heartbeatTimer = null;
    const previous = socket; socket = null;
    if (previous) { previous.onmessage = null; previous.onclose = null; previous.onerror = null; previous.onopen = null; if (previous.readyState < 2) previous.close(1000, 'viewerClosed'); }
  }
  /** @param {number} epoch */
  function retry(epoch) {
    if (closed || epoch !== generation || reconnectTimer !== null) return;
    release(); state.reset(); onState('recovering');
    reconnectTimer = schedule(() => { reconnectTimer = null; void connect(); }, Math.min(1000 * 2 ** Math.min(retries++, 4), 15000));
  }
  async function connect() {
    if (closed) return;
    const epoch = ++generation; onState('connecting');
    try {
      const csrfToken = await authorize();
      if (closed || epoch !== generation) return;
      if (typeof csrfToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(csrfToken)) throw new TypeError('观看会话无效。');
      const connection = socketFactory(url.href, 'craftbody.viewer.v1'); socket = connection;
      const active = () => !closed && epoch === generation && socket === connection;
      /** @param {unknown} value */
      function send(value) {
        if (!active() || connection.readyState !== 1 || connection.bufferedAmount > 65536) throw new Error('观看连接已中断。');
        connection.send(JSON.stringify(value));
      }
      function heartbeat() {
        if (!active()) return;
        try { send({ schemaVersion: 1, type: 'ping', nonce: String(++pingSequence) }); heartbeatTimer = schedule(heartbeat, 10000); }
        catch { retry(epoch); }
      }
      openingTimer = schedule(() => retry(epoch), 15000);
      connection.onopen = () => {
        try { send({ schemaVersion: 1, type: 'subscribe', botName, csrfToken }); heartbeatTimer = schedule(heartbeat, 10000); }
        catch { retry(epoch); }
      };
      connection.onmessage = event => {
        if (!active()) return;
        try {
          const result = state.accept(event.data);
          if (state.resources() !== resourceRevision) {
            closed = true; generation++; release(); state.reset(true); onSnapshot(null); onState('resourcesChanged'); onResourceChange(); return;
          }
          if (!active()) return;
          if (result.status === 'staging' && result.state === null) onSnapshot(null);
          if (result.status === 'snapshot' || result.status === 'update') onSnapshot(result.state);
          if (result.status === 'effects') onEffects(result.effects);
          if (!active()) return;
          send({ schemaVersion: 1, type: 'ack', sequence: state.position().sequence });
          if (result.status === 'snapshot') {
            if (openingTimer !== null) cancel(openingTimer); openingTimer = null; retries = 0; onState('live');
          }
        } catch { retry(epoch); }
      };
      connection.onerror = () => { if (active()) retry(epoch); };
      connection.onclose = () => { if (active()) retry(epoch); };
    } catch { retry(epoch); }
  }
  return Object.freeze({
    start() { if (started || closed) return; started = true; void connect(); },
    close() {
      if (closed) return; closed = true; generation++;
      if (reconnectTimer !== null) cancel(reconnectTimer); reconnectTimer = null;
      release(); state.reset(true); onSnapshot(null); onState('closed');
    },
    inspect: () => ({ closed, ...state.position() })
  });
}
