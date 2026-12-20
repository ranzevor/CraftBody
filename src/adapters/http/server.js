import { createManagementWebSocket } from '../events/managementWebSocket.js';
import { createViewerWebSocket } from '../events/viewerWebSocket.js';
import { resolveViewerRoute, viewerModelsResponse, viewerResourceResponse } from './viewerRoutes.js';
import { maximumWebLoginBodyBytes } from '../../contracts/web-authentication.js';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolveReadRoute } from './readRoutes.js';
import { createDeadlineLatch, awaitRequestDeadline } from './deadline.js';
import { createHttpRequestPolicy, singleHeader, sessionCookie, HttpBoundaryError } from './requestPolicy.js';
import { WebAuthorizationError } from '../../management/webAuthorization.js';
import { createWebRequestJournal, webRequestFingerprint, RequestJournalError } from '../../management/requestJournal.js';
import { ManagementOperationError } from '../../management/application.js';
import { PlayerToolError } from '../../application/playerTools.js';
import { snapshotBoundedJson } from '../../contracts/bounded-json.js';
import { createToolCatalogPages } from '../../contracts/tool-catalog-pages.js';
import { isStateRead, playerFailure } from '../../contracts/player-results.js';
import { readAcceptedOperation } from '../../application/playerResults.js';
/** @typedef {ReturnType<typeof import('../../management/webAuthorization.js').createWebAuthorization>} Authorization */
/** @typedef {import('../../contracts/player-application.js').PlayerApplicationPort} PlayerApplication */
/** @typedef {Readonly<{bytes:Uint8Array,type:string,public:boolean}>} Asset */
/** @typedef {ReturnType<typeof createWebRequestJournal>} Journal */
/** @typedef {{application:PlayerApplication,catalog:ReturnType<typeof createToolCatalogPages>,journal:Journal,release:()=>void,closing:Promise<Readonly<{status:string}>>|null}} Client */

const securityHeaders = Object.freeze({
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'cross-origin-opener-policy': 'same-origin'
});
/** @param {unknown} value @param {readonly string[]} keys */
function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new HttpBoundaryError(400, 'invalidParameters', '请求字段无效。');
  return /** @type {Record<string,any>} */ (value);
}
/** @param {unknown} error @param {boolean} [submitted] @param {import('../../contracts/player-application.js').PlayerOperation|null} [operation] @param {string} [tool] @returns {import('../../management/requestJournal.js').Response} */
function failure(error, submitted = false, operation = null, tool = '') {
  if(isStateRead(tool))operation=null;
  if (error instanceof WebAuthorizationError || error instanceof HttpBoundaryError && [401, 403].includes(error.status)) operation = null;
  let status = 503, code = 'serviceUnavailable', message = '服务暂不可用。', unconfirmed = true;
  if (error instanceof HttpBoundaryError) { status = error.status; code = error.code; message = error.message; unconfirmed = false; }
  else if (error instanceof WebAuthorizationError) {
    status = error.code === 'unauthorized' ? 401 : error.code === 'forbidden' ? 403 : error.code === 'capacity' ? 429 : 503;
    code = error.code; message = error.message; unconfirmed = false;
  } else if (error instanceof RequestJournalError) {
    const errors = {
      conflict: [409, '同一请求标识不能用于不同操作。'],
      capacity: [429, '请求记录已满，请在请求记录中确认并释放已知响应。'],
      invalidRequest: [400, '请求标识不可用。'],
      released: [410, '此请求的响应已确认并释放，请为新的操作使用新的请求标识。'],
      unconfirmed: [409, '请求响应尚未确认，请先查询原请求。'],
      historyCapacity: [429, '本次会话的已确认记录已达上限，请停止已有操作后重新登录。'],
      closed: [503, '请求记录已经关闭。']
    };
    [status, message] = /** @type {[number,string]} */ (errors[error.code]); code = error.code; unconfirmed = false;
  } else if (error instanceof PlayerToolError) {
    status = ['invalidParameters', 'unknownTool', 'unknownIntent'].includes(error.code) ? 400 : error.code === 'requestConflict' ? 409 : 422;
    return Object.freeze({ status, body: Object.freeze({ ok: false, result: playerFailure(error.code, error.message, error.uncertain, operation, tool) }) });
  } else if (error instanceof ManagementOperationError) {
    status = ['invalidParameters', 'unknownTool', 'unknownIntent', 'unknownOperation'].includes(error.code) ? 400 : error.code === 'requestConflict' ? 409 : 422;
    code = error.code; message = error.message; unconfirmed = error.uncertain;
  }
  return Object.freeze({ status, body: Object.freeze({ ok: false, error: Object.freeze({ code, message, outcomeUnconfirmed: unconfirmed || submitted, ...((unconfirmed || submitted) && operation ? { operation } : {}) }) }) });
}
/** @param {import('node:http').IncomingMessage} request @param {number} maxBytes @param {number} deadline @param {import('../../contracts/kernel.js').ClockPort} clock @param {()=>number} sample @param {()=>void} onFault */
function readBody(request, maxBytes, deadline, clock, sample, onFault) {
  const type = singleHeader(request, 'content-type'), encoding = singleHeader(request, 'content-encoding'), length = singleHeader(request, 'content-length');
  if (type === null || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type) || encoding !== null) throw new HttpBoundaryError(415, 'unsupportedBody', '请求体必须是UTF8 JSON。');
  if (length !== null && (!/^(0|[1-9][0-9]*)$/.test(length) || !Number.isSafeInteger(Number(length)))) throw new HttpBoundaryError(400, 'invalidLength', '请求长度无效。');
  if (length !== null && Number(length) > maxBytes) throw new HttpBoundaryError(413, 'bodyTooLarge', '请求体超过上限。');
  /** @type {Buffer[]} */ const parts = []; let size = 0;
  const timeout = () => new HttpBoundaryError(408, 'bodyTimeout', '请求体读取超时。');
  const latch = createDeadlineLatch({ clock, sample, onFault, deadline, timeout, cleanup: () => {
    request.off('data', data); request.off('end', end); request.off('error', failed); request.off('aborted', aborted); parts.length = 0;
  } });
  /** @param {Buffer} bytes */
  function data(bytes) {
    try {
      if (sample() >= deadline) { request.pause(); latch.finish(timeout()); return; }
      size += bytes.length;
      if (size > maxBytes) { request.pause(); latch.finish(new HttpBoundaryError(413, 'bodyTooLarge', '请求体超过上限。')); return; }
      parts.push(Buffer.from(bytes));
    } catch (error) { latch.finish(error); }
  }
  function end() {
    try {
      if (length !== null && Number(length) !== size || request.rawTrailers.length !== 0) throw new HttpBoundaryError(400, 'invalidBody', '请求体长度或尾部无效。');
      let parsed;
      try { const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size)); parsed = snapshotBoundedJson(JSON.parse(text)); }
      catch { throw new HttpBoundaryError(400, 'invalidJson', 'JSON格式或结构超出上限。'); }
      latch.finish(null, parsed);
    } catch (error) { latch.finish(error); }
  }
  /** @param {unknown} error */ function failed(error) { latch.finish(error); }
  function aborted() { latch.finish(new HttpBoundaryError(400, 'requestAborted', '请求体未完整接收。')); }
  request.on('data', data); request.once('end', end); request.once('error', failed); request.once('aborted', aborted);
  latch.arm();
  if (request.aborted || request.destroyed) aborted();
  return latch.done;
}

/** 实际HTTP监听；Web操作分发与MCP共享玩家application契约，但权限和请求日志按浏览器会话隔离。
 * @param {{web:any,authorization:Authorization,management:import('../../contracts/management-application.js').ManagementApplicationPort,createPlayer:(botNames:readonly string[])=>PlayerApplication,clock:import('../../contracts/kernel.js').ClockPort,assets?:ReadonlyMap<string,Asset>,viewerSource?:(botName:string)=>import('../../contracts/viewer.js').ViewerSource|null,requestTimeoutMs?:number,closeTimeoutMs?:number}} options */
export async function startHttpServer({ web, authorization, management, createPlayer, clock, assets = new Map(), viewerSource, requestTimeoutMs = 120000, closeTimeoutMs = 5000 }) {
  if (!web.enabled || !Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > 120000 ||
      !Number.isInteger(closeTimeoutMs) || closeTimeoutMs < 100 || closeTimeoutMs > 120000 || !Number.isInteger(web.maxBodyBytes) ||
      ![[web.wsMaxConnections, 1, 256], [web.wsMaxMessageBytes, 1024, 16777216], [web.wsMaxBufferedBytes, 1024, 16777216]].every(([value, min, max]) => Number.isSafeInteger(value) && value >= min && value <= max) ||
      web.maxBodyBytes < 1024 || web.maxBodyBytes > 16777216 || assets.size > 128) throw new TypeError('HTTP服务配置无效。');
  /** @type {Map<string,Asset>} */ const staticFiles = new Map(); let assetBytes = 0;
  for (const [path, asset] of assets) {
    if (!/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]*$/.test(path) || path.includes('..') || !['text/html; charset=utf-8', 'text/javascript; charset=utf-8', 'text/css; charset=utf-8', 'image/svg+xml', 'text/plain; charset=utf-8'].includes(asset.type)) throw new TypeError('静态资源清单无效。');
    const bytes = Buffer.from(asset.bytes); assetBytes += bytes.length;
    if (assetBytes > 8388608) throw new TypeError('静态资源超过上限。');
    staticFiles.set(path, Object.freeze({ bytes, type: asset.type, public: asset.public }));
  }
  /** @type {ReturnType<typeof createManagementWebSocket>|null} */ let events = null;
  /** @type {ReturnType<typeof createViewerWebSocket>|null} */ let viewer = null;
  let stopped = false, failed = false, inFlight = 0, previousNow = -Infinity;
  /** @type {ReturnType<typeof createHttpRequestPolicy>|null} */ let policy = null;
  /** @type {WeakMap<import('node:http').ServerResponse,number>} */ const responseDeadlines = new WeakMap();
  /** @type {WeakMap<import('node:http').ServerResponse,object>} */ const responseIdentities = new WeakMap();
  /** @type {WeakMap<object,Client>} */ const clients = new WeakMap();
  /** @type {Set<Client>} */ const ownedClients = new Set();
  /** @type {Set<Promise<Readonly<{status:string}>>>} */ const closingClients = new Set();
  let clientCleanupFailed = false;
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  /** @type {Set<Promise<void>>} */ const handlers = new Set();
  /** @type {()=>void} */ let connectionsChanged = () => {};
  const maxConnections = Math.min(1024, Math.max(4, web.wsMaxConnections * 4));
  function sample() {
    let now;
    try { now = clock.nowMonoMs(); } catch { failed = true; throw new HttpBoundaryError(503, 'clockUnavailable', '请求计时服务不可用。'); }
    if (!Number.isFinite(now) || now < 0 || now < previousNow) { failed = true; throw new HttpBoundaryError(503, 'clockUnavailable', '请求计时服务不可用。'); }
    previousNow = now; return now;
  }
  /** @param {number} deadline */
  function nativeDeadline(deadline) {
    const start = clock.nowNativeNanos?.();
    if (start === undefined) return undefined;
    if (typeof start !== 'bigint' || start < 0n) { failed = true; throw new HttpBoundaryError(503, 'clockUnavailable', '原生计时服务不可用。'); }
    const remaining = Math.max(0, deadline - sample());
    return start + BigInt(Math.floor(remaining * 1000000));
  }
  /** @param {Client} entry */
  function closeClient(entry) {
    if (entry.closing) return entry.closing;
    /** @type {(result:Readonly<{status:string}>)=>void} */ let resolve = () => {};
    entry.closing = new Promise(done => { resolve = done; }); closingClients.add(entry.closing);
    /** @type {Promise<Readonly<{status:string}>>[]} */ const work = [];
    try { entry.release(); } catch { clientCleanupFailed = true; }
    try { work.push(entry.journal.dispose()); } catch { clientCleanupFailed = true; }
    try { const applicationClose = entry.application.dispose?.(); if (applicationClose) work.push(applicationClose); } catch { clientCleanupFailed = true; }
    void Promise.allSettled(work).then(results => {
      const failedClose = results.some(result => result.status === 'rejected' || result.value.status === 'failed'); clientCleanupFailed ||= failedClose;
      ownedClients.delete(entry); closingClients.delete(/** @type {Promise<Readonly<{status:string}>>} */ (entry.closing));
      resolve(Object.freeze({ status: clientCleanupFailed ? 'failed' : 'closed' }));
    });
    return entry.closing;
  }
  /** @param {object} identity */
  function client(identity) {
    const existing = clients.get(identity);
    if (existing) return existing;
    const scope = authorization.describe(identity), application = createPlayer(scope.roles.includes('player') ? scope.botNames : []);
    const journal = createWebRequestJournal({ cancel: application.cancelRequest, getAcceptedOperation: key => readAcceptedOperation(application, key),
      maxEntries: 128, maxBytes: 1048576, controlEntries: 128, controlBytes: 262144 });
    /** @type {Client} */ const entry = { application, catalog: createToolCatalogPages(application.listTools(), { maxBytes: 32768 }), journal, release: () => {}, closing: null };
    clients.set(identity, entry); ownedClients.add(entry);
    try {
      entry.release = authorization.subscribe(identity, () => closeClient(entry));
      authorization.describe(identity); return entry;
    } catch (error) { clients.delete(identity); void closeClient(entry); throw error; }
  }
  /** @param {import('node:http').ServerResponse} response @param {()=>void} commit */
  function commitResponse(response, commit) {
    const identity = responseIdentities.get(response);
    /** @param {number} current */
    function publish(current) {
      if (!Number.isFinite(current) || current < previousNow) { failed = true; throw new HttpBoundaryError(503, 'clockUnavailable', '请求计时服务不可用。'); }
      previousNow = current;
      if (stopped || failed) throw new HttpBoundaryError(503, 'serviceUnavailable', 'HTTP服务暂不可用。');
      if (current >= (responseDeadlines.get(response) ?? -Infinity)) throw new HttpBoundaryError(504, 'requestTimeout', '请求已到期。');
      commit();
    }
    if (identity) authorization.withCurrentSession(identity, publish); else publish(sample());
  }
  /** @param {import('node:http').ServerResponse} response @param {number} status @param {unknown} body @param {Record<string,string>} [headers] @param {boolean} [guard] */
  function json(response, status, body, headers = {}, guard = true) {
    if (response.destroyed || response.writableEnded) return;
    const bytes = Buffer.from(JSON.stringify(body), 'utf8');
    if (bytes.length > 1048576) throw new HttpBoundaryError(503, 'responseTooLarge', '响应超过上限，请缩小查询。');
    const publish = () => {
      response.writeHead(status, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8', 'content-length': String(bytes.length), ...headers });
      response.end(bytes);
    };
    if (guard) commitResponse(response, publish); else publish();
  }
  /** @param {Client} owner @param {string} key @param {string} fingerprint @param {number} deadline @param {()=>unknown|Promise<unknown>} execute @param {()=>void} admitted @param {boolean} control @param {string} tool */
  async function run(owner, key, fingerprint, deadline, execute, admitted, control, tool) {
    const ticket = owner.journal.begin(key, fingerprint, { control, readOnly:isStateRead(tool) }); admitted();
    if (ticket.fresh) {
      /** @type {()=>void} */ let cancelTimer = () => {};
      const release = () => { const cancel = cancelTimer; cancelTimer = () => {}; try { cancel(); } catch { failed = true; ticket.unknown(); } };
      try {
        const cancel = clock.scheduleAt(deadline, () => {
          try { if (sample() < deadline) failed = true; } catch { failed = true; }
          ticket.unknown();
        });
        if (ticket.signal.aborted) cancel(); else cancelTimer = cancel;
        if (sample() >= deadline || stopped || failed) { release(); ticket.unknown(); }
        else Promise.resolve().then(() => {
          if (sample() >= deadline || stopped || ticket.signal.aborted) throw new HttpBoundaryError(504, 'requestTimeout', '请求已到期。');
          return execute();
        }).then(value => {
          release();
          try {
            if (sample() >= deadline || stopped || failed) ticket.unknown();
            else ticket.complete({ status: 200, body: { ok: true, result: value } });
          } catch { ticket.unknown(); }
        }, error => {
          release();
          try { if (sample() >= deadline || stopped || failed) ticket.unknown(); else ticket.complete(failure(error,false,isStateRead(tool)?null:readAcceptedOperation(owner.application,key),tool)); }
          catch { ticket.unknown(); }
        });
      } catch { release(); failed = true; ticket.unknown(); }
      void ticket.done.then(release);
    }
    return ticket.done;
  }
  /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response */
  async function handle(request, response) {
    inFlight++; let submitted = false;
    let playerTool='';
    /** @type {()=>import('../../contracts/player-application.js').PlayerOperation|null} */ let acceptedOperation = () => null;
    const abortResponse = () => {};
    response.on('error', abortResponse); response.once('close', () => response.off('error', abortResponse));
    try {
      if (!policy || stopped || failed || inFlight > maxConnections) throw new HttpBoundaryError(503, 'capacity', 'HTTP服务暂不可用。');
      const start = sample(), deadline = start + requestTimeoutMs;
      responseDeadlines.set(response, deadline);
      const method = request.method ?? '', boundary = policy.inspect(request, { write: method !== 'GET' && method !== 'HEAD' });
      const target = boundary.target;
      if (target.includes('?')) throw new HttpBoundaryError(400, 'unexpectedQuery', '此入口不接受查询参数。');
      /** @type {Record<string,string>} */ const cors = boundary.requestOrigin !== null ? { 'access-control-allow-origin': boundary.requestOrigin, 'access-control-allow-credentials': 'true', vary: 'Origin' } : {};
      if (method === 'OPTIONS') throw new HttpBoundaryError(405, 'methodNotAllowed', '此入口只接受同源请求。');
      if (method === 'POST' && target === '/api/session') {
        const args = record(await readBody(request, Math.min(web.maxBodyBytes, maximumWebLoginBodyBytes), Math.min(deadline, start + 10000), clock, sample, () => { failed = true; }), ['mode', 'token']);
        if (args.mode !== web.auth.mode || typeof args.token !== 'string') throw new HttpBoundaryError(400, 'invalidParameters', '登录方式或令牌无效。');
        if (sample() >= deadline || stopped) throw new HttpBoundaryError(504, 'requestTimeout', '请求已到期。');
        const accepted = args.mode === 'localToken' ? authorization.exchangeLocalToken(args.token) : authorization.exchangeBearer(args.token);
        if (sample() >= deadline || stopped) { authorization.logout(accepted.identity); throw new HttpBoundaryError(504, 'requestTimeout', '请求已到期。'); }
        const view = authorization.describe(accepted.identity); responseIdentities.set(response, accepted.identity);
        try { json(response, 200, { ok: true, session: view }, { ...cors, 'set-cookie': policy.cookieName + '=' + accepted.token + '; Path=/; HttpOnly; SameSite=Strict' + (policy.secure ? '; Secure' : '') }); }
        catch (error) { try { authorization.logout(accepted.identity); } catch {} throw error; }
        return;
      }
      if (method === 'GET' && target === '/api/session/status') {
        let authenticated = false;
        try {
          const identity = authorization.authenticate(sessionCookie(request, policy.cookieName));
          responseIdentities.set(response, identity); authenticated = true;
        } catch (error) {
          if (!(error instanceof WebAuthorizationError) || error.code !== 'unauthorized') throw error;
        }
        json(response, 200, { ok: true, authenticated }, cors); return;
      }
      const asset = staticFiles.get(target);
      if ((method === 'GET' || method === 'HEAD') && asset?.public) {
        commitResponse(response, () => {
          response.writeHead(200, { ...securityHeaders, 'content-type': asset.type, 'content-length': String(asset.bytes.length) });
          response.end(method === 'HEAD' ? undefined : asset.bytes);
        }); return;
      }
      let identity;
      try { identity = authorization.authenticate(sessionCookie(request, policy.cookieName)); }
      catch (error) {
        if (!(error instanceof WebAuthorizationError) || error.code !== 'unauthorized' || method !== 'GET' ||
            asset?.type !== 'text/html; charset=utf-8' || singleHeader(request, 'sec-fetch-mode') !== 'navigate' ||
            singleHeader(request, 'sec-fetch-dest') !== 'document') throw error;
        commitResponse(response, () => {
          response.writeHead(303, { ...securityHeaders, location: '/', 'content-length': '0' }); response.end();
        }); return;
      }
      responseIdentities.set(response, identity);
      if (method === 'GET' && target === '/api/session') { json(response, 200, { ok: true, session: authorization.describe(identity) }, cors); return; }
      const viewerRoute = method === 'GET' ? resolveViewerRoute(target) : null;
      if (viewerRoute) {
        authorization.requireRole(identity, 'viewer', viewerRoute.botName);
        const source = viewerSource?.(viewerRoute.botName);
        if (!source) throw new HttpBoundaryError(503, 'viewerUnavailable', '此角色的观看素材尚未就绪。');
        const controller = new AbortController(), abort = () => controller.abort(), release = authorization.subscribe(identity, abort);
        response.once('close', abort);
        try {
          /** @type {Promise<unknown>} */
          const pending = viewerRoute.kind === 'models' ? source.models({ ...(viewerRoute.cursor ? { cursor: viewerRoute.cursor } : {}), signal: controller.signal }) :
            source.resource({ revision: /** @type {string} */ (viewerRoute.revision), name: /** @type {string} */ (viewerRoute.name), signal: controller.signal });
          const value = await awaitRequestDeadline(pending, { clock, sample, onFault: () => { failed = true; }, deadline,
            timeout: () => new HttpBoundaryError(504, 'requestTimeout', '观看资源读取已到期。') });
          authorization.requireRole(identity, 'viewer', viewerRoute.botName);
          if (viewerRoute.kind === 'models') json(response, 200, { ok: true, ...viewerModelsResponse(/** @type {import('../../contracts/viewer.js').ViewerModelsPage} */ (value), viewerRoute.botName) }, cors);
          else {
            const bytes = viewerResourceResponse(/** @type {import('../../contracts/viewer.js').ViewerResource} */ (value));
            commitResponse(response, () => {
              response.writeHead(200, { ...securityHeaders, ...cors, 'content-type': 'image/png', 'content-length': String(bytes.length) }); response.end(bytes);
            });
          }
        } finally { controller.abort(); release(); response.off('close', abort); }
        return;
      }
      if (method === 'POST') authorization.requireCsrf(identity, singleHeader(request, 'x-craftbody-csrf'));
      if (method === 'POST' && target === '/api/session/logout') {
        const args = record(await readBody(request, web.maxBodyBytes, Math.min(deadline, start + 10000), clock, sample, () => { failed = true; }), []);
        if (Object.keys(args).length !== 0) throw new HttpBoundaryError(400, 'invalidParameters', '登出不接受参数。');
        authorization.requireCsrf(identity, singleHeader(request, 'x-craftbody-csrf')); authorization.logout(identity); responseIdentities.delete(response);
        json(response, 200, { ok: true }, { ...cors, 'set-cookie': policy.cookieName + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + (policy.secure ? '; Secure' : '') }); return;
      }
      const acknowledgement = /^\/api\/requests\/by-id\/([A-Za-z0-9_.-]{1,128})\/acknowledge$/.exec(target);
      if (method === 'POST' && acknowledgement) {
        record(await readBody(request, web.maxBodyBytes, Math.min(deadline, start + 10000), clock, sample, () => { failed = true; }), []);
        authorization.requireCsrf(identity, singleHeader(request, 'x-craftbody-csrf'));
        const released = client(identity).journal.acknowledge(acknowledgement[1]);
        json(response, 200, { ok: true, released }, cors); return;
      }
      const catalogPage = /^\/api\/player\/tools\/after\/([0-9a-f-]{36})$/.exec(target);
      if (method === 'GET' && (target === '/api/player/tools' || catalogPage)) {
        authorization.requireRole(identity, 'player'); const owner = client(identity);
        let page;
        try { page = owner.catalog.read(catalogPage?.[1]); }
        catch (error) { throw new HttpBoundaryError(error instanceof TypeError ? 400 : 503, error instanceof TypeError ? 'invalidCursor' : 'metadataCapacity',
          error instanceof TypeError ? '工具目录引用无效，请重新读取第一页。' : '工具说明超过目录页限额。'); }
        json(response, 200, { ok: true, ...page }, cors); return;
      }
      if (method === 'GET' && target === '/api/management/operations') {
        json(response, 200, { ok: true, operations: management.listSpecs(identity) }, cors); return;
      }
      if (method === 'GET' && target.startsWith('/api/requests')) {
        const owner = client(identity);
        if (target === '/api/requests') { json(response, 200, { ok: true, ...owner.journal.list() }, cors); return; }
        const match = /^\/api\/requests\/(after|by-id)\/([A-Za-z0-9_.-]{1,128})$/.exec(target);
        if (!match) throw new HttpBoundaryError(404, 'notFound', '没有此请求查询入口。');
        if (match[1] === 'after') json(response, 200, { ok: true, ...owner.journal.list({ after: match[2] }) }, cors);
        else {
          const entry = owner.journal.lookup(match[2]);
          if (!entry) throw new HttpBoundaryError(404, 'requestNotFound', '当前会话没有此请求。');
          json(response, 200, { ok: true, request: entry }, cors);
        }
        return;
      }
      const read = method === 'GET' ? resolveReadRoute(target) : null;
      if (read) {
        const controller = new AbortController(), context = { signal: controller.signal, deadlineNanos: nativeDeadline(deadline) };
        try {
          if (read.kind === 'player') {
            authorization.requireRole(identity, 'player');
            playerTool=read.name;
          }
          // GET 没有外部请求标识。冒号不在 POST 的标识字符集内，避免超时取消同名动作。
          const pending = read.kind === 'player' ? client(identity).application.call(read.name, read.args, { ...context, requestKey: 'http-read:'+randomUUID() }) :
            management.call(identity, read.name, read.args, context);
          const result = await awaitRequestDeadline(Promise.resolve(pending), {
            clock, sample, onFault: () => { failed = true; }, deadline,
            timeout: () => new HttpBoundaryError(504, 'requestTimeout', '查询已到期。')
          });
          json(response, 200, { ok: true, result }, cors); return;
        } finally { controller.abort(); }
      }
      if (method === 'POST' && (target === '/api/player/call' || target === '/api/management/call')) {
        const args = record(await readBody(request, web.maxBodyBytes, Math.min(deadline, start + 10000), clock, sample, () => { failed = true; }), ['requestId', 'name', 'arguments']);
        if (typeof args.requestId !== 'string' || typeof args.name !== 'string' || args.name.length > 100 || !Object.hasOwn(args, 'arguments')) throw new HttpBoundaryError(400, 'invalidParameters', '请求需包含requestId、name和arguments。');
        const owner = client(identity), fingerprint = webRequestFingerprint(method, target, args);
        const player = target === '/api/player/call';
        if (player) authorization.requireRole(identity, 'player');
        else if (!management.listSpecs(identity).some(spec => spec.name === args.name)) throw new WebAuthorizationError('forbidden');
        if(player)playerTool=args.name;
        if (player&&!isStateRead(playerTool)) acceptedOperation = () => readAcceptedOperation(owner.application, args.requestId);
        const control = player ? args.name === 'control_operations' && ['cancel', 'interrupt', 'clear_pending', 'stop_motion', 'release_item'].includes(args.arguments?.intent) ||
          args.name === 'control_session' && args.arguments?.intent === 'disconnect' : args.name === 'bot.disconnect';
        const pending = run(owner, args.requestId, fingerprint, deadline, () => {
          authorization.requireCsrf(identity, singleHeader(request, 'x-craftbody-csrf'));
          if (player) {
            authorization.requireRole(identity, 'player');
            return owner.application.call(args.name, args.arguments, { requestKey: args.requestId, signal: owner.journal.begin(args.requestId, fingerprint).signal, deadlineNanos: nativeDeadline(deadline) });
          }
          return management.call(identity, args.name, args.arguments, { signal: owner.journal.begin(args.requestId, fingerprint).signal, deadlineNanos: nativeDeadline(deadline) });
        }, () => { submitted = true; }, control,playerTool);
        const outcome = await awaitRequestDeadline(pending, { clock, sample, onFault: () => { failed = true; }, deadline,
          timeout: () => new HttpBoundaryError(504, 'requestTimeout', '请求已到期；原请求仍可查询。') });
        authorization.describe(identity);
        if (sample() >= deadline || stopped) throw new HttpBoundaryError(504, 'requestTimeout', '请求已到期；可用原requestId查询。');
        json(response, outcome.status, outcome.body, cors); return;
      }
      if ((method === 'GET' || method === 'HEAD') && asset) {
        authorization.describe(identity);
        commitResponse(response, () => {
          response.writeHead(200, { ...securityHeaders, 'content-type': asset.type, 'content-length': String(asset.bytes.length) });
          response.end(method === 'HEAD' ? undefined : asset.bytes);
        }); return;
      }
      throw new HttpBoundaryError(404, 'notFound', '没有此入口。');
    } catch (error) {
      try {
        let outcome = failure(error, submitted,null,playerTool);
        const identity = responseIdentities.get(response);
        if (identity && !(error instanceof WebAuthorizationError) && !(error instanceof HttpBoundaryError && [401, 403].includes(error.status))) {
          try {
            authorization.describe(identity);
            const recovered = failure(error, submitted, acceptedOperation(),playerTool);
            // 接受记录读取也是外部端口；发送错误事实前再次核当前主体。
            authorization.describe(identity); outcome = recovered;
          } catch (authorizationError) {
            if (authorizationError instanceof WebAuthorizationError) outcome = failure(authorizationError, submitted);
          }
        }
        if (!request.complete) response.setHeader('connection', 'close');
        json(response, outcome.status, outcome.body, {}, false);
      } catch { response.destroy(); }
    } finally { inFlight--; request.resume(); if (failed && policy) void dispose(); }
  }
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 10000, headersTimeout: 10000, keepAliveTimeout: 5000 }, (request, response) => { const work = handle(request, response); handlers.add(work); void work.then(() => handlers.delete(work), () => { handlers.delete(work); failed = true; void dispose(); }); });
  server.maxConnections = maxConnections; server.maxHeadersCount = 64; server.maxRequestsPerSocket = 100;
  server.setTimeout(15000, socket => socket.destroy());
  server.on('connection', socket => { sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => { sockets.delete(socket); connectionsChanged(); }); });
  server.on('checkContinue', (_request, response) => { response.writeHead(417, { connection: 'close', 'content-length': '0' }); response.end(); });
  server.on('checkExpectation', (_request, response) => { response.writeHead(417, { connection: 'close', 'content-length': '0' }); response.end(); });
  server.on('upgrade', (request, socket, head) => {
    if (request.url === '/api/viewer' && viewer) viewer.upgrade(request, socket, head);
    else if (events) events.upgrade(request, socket, head);
    else socket.destroy();
  });
  server.on('connect', (_request, socket) => { socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); });
  server.on('clientError', (_error, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); else socket.destroy(); });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => {
    const error = (/** @type {Error} */ value) => { server.off('listening', listening); reject(value); };
    const listening = () => { server.off('error', error); resolve(); };
    server.once('error', error); server.once('listening', listening); server.listen({ host: web.host, port: web.port, exclusive: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new TypeError('HTTP监听地址无效。'); }
  try { policy = createHttpRequestPolicy({ host: web.host, address: address.address, port: address.port, mode: web.auth.mode, allowedOrigins: web.allowedOrigins, proxy: web.proxy }); }
  catch (error) { await new Promise(resolve => server.close(resolve)); throw error; }
  events = createManagementWebSocket({ web, policy, authorization, application: identity => client(identity).application });
  if (viewerSource) viewer = createViewerWebSocket({ web, policy, authorization, source: viewerSource });
  /** @type {Promise<Readonly<{status:string,connections:number,pendingRequests:number}>>|null} */ let disposal = null;
  function dispose() {
    if (disposal) return disposal;
    /** @type {(value:Readonly<{status:string,connections:number,pendingRequests:number}>)=>void} */ let finish = () => {};
    disposal = new Promise(/** @param {(value:Readonly<{status:string,connections:number,pendingRequests:number}>)=>void} resolve */ resolve => { finish = resolve; });
    stopped = true; let networkClosed = false, networkStarted = false, finished = false, installing = true;
    /** @type {boolean|null} */ let proposedTimeout = null;
    /** @type {number|null} */ let closingDeadline = null;
    /** @type {()=>void} */ let cancelTimer = () => {};
    /** @type {()=>void} */ let finishNetwork = () => {};
    const network = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { finishNetwork = resolve; });
    const closeNetwork = () => {
      if (networkStarted) return;
      networkStarted = true; server.close(error => { if (error) failed = true; networkClosed = true; finishNetwork(); connectionsChanged(); });
      server.closeAllConnections(); for (const socket of sockets) socket.destroy();
    };
    /** @param {boolean} timedOut */
    function settle(timedOut) {
      if (finished) return;
      if (installing) { proposedTimeout = (proposedTimeout ?? false) || timedOut; return; }
      timedOut ||= proposedTimeout ?? false;
      finished = true;
      const cancel = cancelTimer; cancelTimer = () => {};
      try { cancel(); } catch { failed = true; }
      try { if (closingDeadline !== null && sample() >= closingDeadline) timedOut = true; } catch { failed = true; }
      finish(Object.freeze({ status: failed ? 'failed' : timedOut ? 'timeout' : 'closed', connections: sockets.size, pendingRequests: inFlight }));
    }
    /** @type {Promise<Readonly<{status:string}>>[]} */
    const work = [...ownedClients].map(closeClient);
    work.push(...closingClients);
    if (events) work.push(events.dispose());
    if (viewer) work.push(viewer.dispose());
    try { work.push(authorization.dispose()); } catch (error) { work.push(Promise.reject(error)); }
    try { const managementClose = management.dispose?.(); if (managementClose) work.push(managementClose); } catch (error) { work.push(Promise.reject(error)); }
    const settled = Promise.allSettled(work), active = Promise.all([...handlers]);
    const drained = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => {
      connectionsChanged = () => { if (networkClosed && sockets.size === 0) resolve(); };
    });
    try {
      const deadline = sample() + closeTimeoutMs; closingDeadline = deadline;
      cancelTimer = clock.scheduleAt(deadline, () => {
        try { if (sample() < deadline) failed = true; } catch { failed = true; }
        closeNetwork(); settle(true);
      });
      installing = false;
      closeNetwork();
      if (proposedTimeout !== null) settle(proposedTimeout);
      Promise.all([settled, network, active, drained]).then(([results]) => {
        if (clientCleanupFailed || results.some(result => result.status === 'rejected' || result.value.status === 'failed')) failed = true;
        settle(false);
      }, () => { failed = true; settle(false); });
    } catch { failed = true; installing = false; closeNetwork(); settle(proposedTimeout ?? !networkClosed); }
    return disposal;
  }
  server.on('error', () => { failed = true; void dispose(); });
  return Object.freeze({ origin: policy.origin, address: Object.freeze({ address: address.address, port: address.port }), dispose,
    inspect: () => Object.freeze({ stopped, failed, connections: sockets.size, pendingRequests: inFlight, browserSessions: ownedClients.size, events: events?.inspect(), viewer: viewer?.inspect() }) });
}
