import { WebSocketServer, WebSocket } from 'ws';
import { createAuthorizedPlayerEvents } from '../../management/playerEvents.js';
import { WebAuthorizationError } from '../../management/webAuthorization.js';
import { EventStreamError } from '../../application/eventStream.js';
import { parseWebEventSubscription } from '../../contracts/web-events.js';
import { HttpBoundaryError, singleHeader, sessionCookie } from '../http/requestPolicy.js';

/** 与HTTP共用身份及玩家application；这里只传输现有事件，不执行玩家或管理写操作。
 * @param {{web:any,policy:ReturnType<typeof import('../http/requestPolicy.js').createHttpRequestPolicy>,authorization:ReturnType<typeof import('../../management/webAuthorization.js').createWebAuthorization>,application:(identity:object)=>import('../../contracts/player-application.js').PlayerApplicationPort}} options */
export function createManagementWebSocket({ web, policy, authorization, application }) {
  for (const [value, minimum, maximum] of [[web.wsMaxConnections, 1, 256], [web.wsMaxMessageBytes, 1024, 16777216], [web.wsMaxBufferedBytes, 1024, 16777216]]) {
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new TypeError('管理WebSocket限额无效。');
  }
  const server = new WebSocketServer(/** @type {any} */ ({ noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: web.wsMaxMessageBytes,
    maxFragments: 128, maxBufferedChunks: 128, autoPong: false, closeTimeout: 1000,
    handleProtocols: () => 'craftbody.events.v1' }));
  /** @type {Set<()=>void>} */ const connections = new Set();
  /** @type {Set<Promise<void>>} */ const tasks = new Set();
  let stopped = false;
  /** @param {import('ws').WebSocket} ws @param {object} identity @param {import('../../contracts/player-application.js').PlayerApplicationPort} app */
  function connected(ws, identity, app) {
    const controller = new AbortController();
    let ended = false, subscribed = false, selected = /** @type {string|null} */ (null);
    /** @type {ReturnType<typeof createAuthorizedPlayerEvents>|null} */ let owner = null;
    /** @type {()=>void} */ let release = () => {};
    /** @type {((error:Error)=>void)|null} */ let pendingSend = null;
    const initialTimer = setTimeout(() => stop(1008, 'subscriptionRequired'), 10000);
    function cleanup() {
      if (ended) return; ended = true; clearTimeout(initialTimer); controller.abort();
      owner?.dispose(); release(); release = () => {};
      pendingSend?.(new EventStreamError('closed')); pendingSend = null;
    }
    /** @param {number} code @param {string} reason @param {boolean} [immediate] */
    function stop(code, reason, immediate = false) {
      cleanup();
      if (immediate) ws.terminate(); else if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
    }
    const dispose = () => stop(1001, 'serviceClosed', true); connections.add(dispose);
    // 协议解析器已启动关闭握手时，保留其关闭码与固定关闭期限。
    ws.on('error', () => stop(1011, 'transportUnavailable', ws.readyState !== WebSocket.CLOSING));
    ws.once('close', () => { cleanup(); connections.delete(dispose); });
    /** @param {unknown} value */
    function send(value) {
      if (ended || ws.readyState !== WebSocket.OPEN) return Promise.reject(new EventStreamError('closed'));
      const bytes = Buffer.from(JSON.stringify(value));
      if (bytes.length > web.wsMaxMessageBytes) { stop(1009, 'messageTooLarge'); return Promise.reject(new EventStreamError('capacity')); }
      if (ws.bufferedAmount + bytes.length + 14 > web.wsMaxBufferedBytes) { stop(1013, 'recoveryRequired'); return Promise.reject(new EventStreamError('capacity')); }
      return new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => {
        const timer = setTimeout(() => { finish(new EventStreamError('slowConsumer')); stop(1013, 'recoveryRequired'); }, 10000);
        /** @param {Error|null} [error] */
        function finish(error) { if (pendingSend !== finish) return; pendingSend = null; clearTimeout(timer); if (error) reject(error); else resolve(); }
        pendingSend = finish;
        try {
          authorization.requireRole(identity, 'player', selected);
          authorization.withCurrentSession(identity, () => { if (ended) throw new EventStreamError('closed'); ws.send(bytes, { binary: false, compress: false }, finish); });
        } catch (error) { finish(/** @type {Error} */ (error)); }
      });
    }
    /** @param {unknown} error */
    function failed(error) {
      if (ended) return;
      if (error instanceof WebAuthorizationError) stop(1008, 'authorizationExpired', true);
      else if (error instanceof EventStreamError && ['recoveryRequired', 'capacity', 'slowConsumer'].includes(error.code)) stop(1013, 'recoveryRequired');
      else stop(1008, 'subscriptionRejected');
    }
    /** @param {import('ws').RawData} bytes @param {boolean} binary */
    async function message(bytes, binary) {
      if (ended) return;
      if (subscribed || binary) { stop(binary ? 1003 : 1008, binary ? 'textRequired' : 'duplicateSubscription'); return; }
      subscribed = true; clearTimeout(initialTimer);
      try {
        const input = parseWebEventSubscription(new TextDecoder('utf-8', { fatal: true }).decode(/** @type {Buffer} */ (bytes)));
        authorization.requireCsrf(identity, input.csrfToken); authorization.requireRole(identity, 'player', input.botName); selected = input.botName;
        const initial = await /** @type {NonNullable<typeof owner>} */ (owner).openAsync({ botNames: [input.botName], ...(input.cursor === undefined ? {} : { cursor: input.cursor }), signal: controller.signal, maxBuffered: 128 });
        if (ended) { initial.subscription?.close(); return; }
        await send({ schemaVersion: 1, type: initial.status, cursor: initial.cursor, ...(initial.reason === null ? {} : { reason: initial.reason }), ...(initial.snapshot === undefined ? {} : { snapshot: initial.snapshot }) });
        if (!initial.subscription) { stop(1000, 'snapshotRequired'); return; }
        for await (const event of initial.subscription) await send({ schemaVersion: 1, type: 'event', event });
        if (!ended) stop(1000, 'streamClosed');
      } catch (error) { failed(error); }
    }
    ws.on('message', (bytes, binary) => { const task = message(bytes, binary); tasks.add(task); void task.finally(() => tasks.delete(task)); });
    ws.on('ping', bytes => {
      try {
        authorization.withCurrentSession(identity, () => {
          if (ended) return;
          if (ws.bufferedAmount + bytes.length + 14 > web.wsMaxBufferedBytes) { stop(1013, 'recoveryRequired'); return; }
          ws.pong(bytes, false);
        });
      } catch (error) { failed(error); }
    });
    try { release = authorization.subscribe(identity, () => stop(1008, 'authorizationExpired', true)); owner = createAuthorizedPlayerEvents({ application: app, authorization, identity }); authorization.describe(identity); }
    catch (error) { failed(error); }
  }
  return Object.freeze({
    /** @param {import('node:http').IncomingMessage} request @param {import('node:stream').Duplex} socket @param {Buffer} head */
    upgrade(request, socket, head) {
      try {
        if (stopped) throw new HttpBoundaryError(503, 'unavailable', '事件入口已关闭。');
        const boundary = policy.inspect(request, { write: true });
        if (boundary.target !== '/api/events') throw new HttpBoundaryError(404, 'notFound', '没有此事件入口。');
        if (request.method !== 'GET' || singleHeader(request, 'sec-websocket-protocol') !== 'craftbody.events.v1' ||
            singleHeader(request, 'authorization') !== null || singleHeader(request, 'content-length') !== null || singleHeader(request, 'transfer-encoding') !== null) throw new HttpBoundaryError(400, 'invalidHandshake', '事件握手无效。');
        for (const header of ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions']) singleHeader(request, header);
        const identity = authorization.authenticate(sessionCookie(request, policy.cookieName)); authorization.requireRole(identity, 'player');
        if (connections.size >= web.wsMaxConnections) throw new HttpBoundaryError(429, 'capacity', '事件连接已满。');
        const app = application(identity);
        if (!app.events && !app.asyncEvents) throw new HttpBoundaryError(503, 'unavailable', '此应用没有事件端口。');
        authorization.withCurrentSession(identity, () => server.handleUpgrade(request, socket, head, ws => connected(ws, identity, app)));
      } catch (error) {
        const status = error instanceof HttpBoundaryError ? error.status : error instanceof WebAuthorizationError ? error.code === 'unauthorized' ? 401 : error.code === 'capacity' ? 429 : 403 : 503;
        socket.end('HTTP/1.1 ' + status + ' Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      }
    },
    async dispose() { stopped = true; for (const close of [...connections]) close(); await Promise.allSettled([...tasks]); await new Promise(resolve => server.close(resolve)); return { status: 'closed' }; },
    inspect: () => Object.freeze({ stopped, connections: connections.size, tasks: tasks.size })
  });
}
