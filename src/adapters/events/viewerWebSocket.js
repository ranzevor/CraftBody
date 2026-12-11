import { WebSocketServer, WebSocket } from 'ws';
import { parseViewerClientMessage, viewerStateLimits } from '../../contracts/viewer.js';
import { createViewerState } from '../../viewer/viewerState.js';
import { WebAuthorizationError } from '../../management/webAuthorization.js';
import { HttpBoundaryError, singleHeader, sessionCookie } from '../http/requestPolicy.js';

/** @param {{web:any,policy:ReturnType<typeof import('../http/requestPolicy.js').createHttpRequestPolicy>,authorization:ReturnType<typeof import('../../management/webAuthorization.js').createWebAuthorization>,source:(botName:string)=>import('../../contracts/viewer.js').ViewerSource|null}} options */
export function createViewerWebSocket({ web, policy, authorization, source }) {
  const server = new WebSocketServer(/** @type {any} */ ({ noServer: true, clientTracking: false, perMessageDeflate: false,
    maxPayload: 1024, maxFragments: 32, maxBufferedChunks: 32, autoPong: false, closeTimeout: 1000,
    handleProtocols: () => 'craftbody.viewer.v1' }));
  /** @type {Set<()=>void>} */ const connections = new Set();
  /** @type {Set<Promise<void>>} */ const tasks = new Set();
  let stopped = false, cleanupFailed = false;
  /** @param {import('ws').WebSocket} ws @param {object} identity */
  function connected(ws, identity) {
    const controller = new AbortController(), state = createViewerState();
    /** @type {Map<number,number>} */ const unacknowledged = new Map();
    let ended = false, subscribed = false, selected = /** @type {string|null} */ (null), lastSent = -1, lastAck = -1, retainedBytes = 0;
    /** @type {import('../../contracts/viewer.js').ViewerStream|null} */ let stream = null;
    /** @type {()=>void} */ let release = () => {};
    /** @type {((error?:Error)=>void)|null} */ let pendingSend = null;
    /** @type {((error?:Error)=>void)|null} */ let capacityAvailable = null;
    let activityTimer = setTimeout(() => stop(1008, 'subscriptionRequired'), 10000);
    /** @param {Promise<void>} task */
    function track(task) { tasks.add(task); void task.then(() => tasks.delete(task), () => { cleanupFailed = true; tasks.delete(task); }); }
    function cleanup() {
      if (ended) return;
      ended = true; clearTimeout(activityTimer); controller.abort(); release(); release = () => {};
      pendingSend?.(new Error('closed')); pendingSend = null;
      capacityAvailable?.(new Error('closed')); capacityAvailable = null;
      unacknowledged.clear(); retainedBytes = 0; state.reset(true);
      if (stream) { const previous = stream; stream = null; track(Promise.resolve().then(() => previous.close())); }
    }
    /** @param {number} code @param {string} reason @param {boolean} [immediate] */
    function stop(code, reason, immediate = false) {
      cleanup();
      if (immediate) ws.terminate(); else if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
    }
    /** @param {unknown} error */
    function failed(error) {
      if (ended) return;
      if (error instanceof WebAuthorizationError) stop(1008, 'authorizationExpired', true);
      else stop(1011, 'streamUnavailable');
    }
    function activity() { clearTimeout(activityTimer); activityTimer = setTimeout(() => stop(1008, 'heartbeatRequired'), 30000); }
    const dispose = () => stop(1001, 'serviceClosed', true); connections.add(dispose);
    ws.once('close', () => { cleanup(); connections.delete(dispose); });
    ws.on('error', () => stop(1011, 'transportUnavailable', ws.readyState !== WebSocket.CLOSING));
    /** @param {number} bytes */
    async function waitForCapacity(bytes) {
      while (!ended && (unacknowledged.size >= 8 || retainedBytes + bytes + 14 > web.wsMaxBufferedBytes)) {
        await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => {
          const timer = setTimeout(() => { finish(new Error('slowConsumer')); stop(1013, 'recoveryRequired'); }, 10000);
          /** @param {Error} [error] */
          function finish(error) { if (capacityAvailable !== finish) return; capacityAvailable = null; clearTimeout(timer); if (error) reject(error); else resolve(); }
          capacityAvailable = finish;
        });
      }
      if (ended) throw new Error('closed');
    }
    /** @param {import('../../contracts/viewer.js').ViewerMessage} value */
    async function send(value) {
      if (ended || ws.readyState !== WebSocket.OPEN) throw new Error('closed');
      const text = JSON.stringify(value), bytes = Buffer.from(text);
      if (bytes.length > Math.min(web.wsMaxMessageBytes, viewerStateLimits.messageBytes) || bytes.length + 14 > web.wsMaxBufferedBytes) {
        stop(1009, 'messageTooLarge'); throw new Error('messageTooLarge');
      }
      const result = state.accept(text);
      if (result.status === 'ignored' || lastSent >= 0 && value.sequence !== lastSent + 1) throw new Error('staleFrame');
      await waitForCapacity(bytes.length);
      await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => {
        const timer = setTimeout(() => { finish(new Error('slowConsumer')); stop(1013, 'recoveryRequired'); }, 10000);
        /** @param {Error} [error] */
        function finish(error) { if (pendingSend !== finish) return; pendingSend = null; clearTimeout(timer); if (error) reject(error); else resolve(); }
        pendingSend = finish;
        try {
          authorization.requireRole(identity, 'viewer', selected);
          authorization.withCurrentSession(identity, () => {
            if (ended) throw new Error('closed');
            if (ws.bufferedAmount + bytes.length + 14 > web.wsMaxBufferedBytes) { stop(1013, 'recoveryRequired'); throw new Error('slowConsumer'); }
            lastSent = value.sequence; unacknowledged.set(lastSent, bytes.length + 14); retainedBytes += bytes.length + 14;
            ws.send(bytes, { binary: false, compress: false }, error => finish(error ?? undefined));
          });
        } catch (error) { finish(/** @type {Error} */ (error)); }
      });
    }
    /** @param {string} botName */
    async function open(botName) {
      try {
        const owner = source(botName);
        if (!owner) { stop(1013, 'viewerUnavailable'); return; }
        const opened = await owner.open({ signal: controller.signal });
        if (ended) { await opened.close(); return; }
        stream = opened;
        while (!ended) {
          authorization.requireRole(identity, 'viewer', botName);
          const next = await opened.next();
          if (ended) break;
          if (next.done) { stop(1000, 'streamClosed'); break; }
          await send(next.value);
        }
      } catch (error) { failed(error); }
    }
    ws.on('message', (bytes, binary) => {
      if (ended) return;
      try {
        if (binary) { stop(1003, 'textRequired'); return; }
        const input = parseViewerClientMessage(new TextDecoder('utf-8', { fatal: true }).decode(/** @type {Buffer} */ (bytes)));
        authorization.requireRole(identity, 'viewer', selected);
        if (!subscribed) {
          if (input.type !== 'subscribe') { stop(1008, 'subscriptionRequired'); return; }
          authorization.requireCsrf(identity, input.csrfToken); authorization.requireRole(identity, 'viewer', input.botName);
          subscribed = true; selected = input.botName; activity(); track(open(input.botName)); return;
        }
        if (input.type === 'subscribe') { stop(1008, 'duplicateSubscription'); return; }
        if (input.type === 'ack') {
          if (input.sequence > lastSent) { stop(1008, 'invalidAcknowledgement'); return; }
          if (input.sequence > lastAck) {
            lastAck = input.sequence;
            for (const [sequence, size] of unacknowledged) if (sequence <= lastAck) { unacknowledged.delete(sequence); retainedBytes -= size; }
            capacityAvailable?.();
          }
        }
        activity();
      } catch (error) {
        if (error instanceof WebAuthorizationError) failed(error); else stop(1008, 'invalidMessage');
      }
    });
    ws.on('ping', bytes => {
      try { authorization.withCurrentSession(identity, () => {
        if (ended) return;
        if (ws.bufferedAmount + bytes.length + 14 > web.wsMaxBufferedBytes) { stop(1013, 'recoveryRequired'); return; }
        ws.pong(bytes, false);
      }); } catch (error) { failed(error); }
    });
    try { release = authorization.subscribe(identity, () => stop(1008, 'authorizationExpired', true)); authorization.describe(identity); }
    catch (error) { failed(error); }
  }
  return Object.freeze({
    /** @param {import('node:http').IncomingMessage} request @param {import('node:stream').Duplex} socket @param {Buffer} head */
    upgrade(request, socket, head) {
      try {
        if (stopped) throw new HttpBoundaryError(503, 'unavailable', '观看入口已关闭。');
        const boundary = policy.inspect(request, { write: true });
        if (boundary.target !== '/api/viewer') throw new HttpBoundaryError(404, 'notFound', '没有此观看入口。');
        if (request.method !== 'GET' || singleHeader(request, 'sec-websocket-protocol') !== 'craftbody.viewer.v1' ||
            singleHeader(request, 'authorization') !== null || singleHeader(request, 'content-length') !== null || singleHeader(request, 'transfer-encoding') !== null) throw new HttpBoundaryError(400, 'invalidHandshake', '观看握手无效。');
        for (const header of ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions']) singleHeader(request, header);
        const identity = authorization.authenticate(sessionCookie(request, policy.cookieName)); authorization.requireRole(identity, 'viewer');
        if (connections.size >= web.wsMaxConnections) throw new HttpBoundaryError(429, 'capacity', '观看连接已满。');
        authorization.withCurrentSession(identity, () => server.handleUpgrade(request, socket, head, ws => connected(ws, identity)));
      } catch (error) {
        const status = error instanceof HttpBoundaryError ? error.status : error instanceof WebAuthorizationError ? error.code === 'unauthorized' ? 401 : error.code === 'capacity' ? 429 : 403 : 503;
        socket.end('HTTP/1.1 ' + status + ' Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      }
    },
    async dispose() {
      stopped = true; for (const close of [...connections]) close();
      while (tasks.size) await Promise.allSettled([...tasks]);
      await new Promise(resolve => server.close(resolve));
      return { status: cleanupFailed ? 'failed' : 'closed' };
    },
    inspect: () => Object.freeze({ stopped, connections: connections.size, tasks: tasks.size, cleanupFailed })
  });
}
